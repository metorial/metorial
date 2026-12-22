import { randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const userConfig = z.object({
  userEmail: z
    .string()
    .trim()
    .toLowerCase()
    .min(3)
    .describe('Email address of the Acrobat Sign user used for this connection.')
});
const registration = userConfig.extend({ token: z.string().min(32) });
const types = ['AGREEMENT_WORKFLOW_COMPLETED', 'AGREEMENT_REJECTED'] as const;
const text = z.string().nullish();
const delivery = z.object({
  event: z.string(),
  eventDate: text,
  webhookId: text,
  actingUserEmail: text,
  participantUserEmail: text,
  agreement: z.object({ id: z.string().min(1), name: text, status: text }).nullish()
});
const eventSchema = z.object({
  event: z.enum(types),
  agreementId: z.string(),
  name: z.string().nullable(),
  status: z.string().nullable(),
  actingUserEmail: z.string().nullable(),
  occurredAt: z.string().nullable()
});

export const accountAgreements = triggerGroup(spec, {
  key: 'account_agreements',
  name: 'Account Agreement Events',
  description: 'Completed and rejected agreements reported by an Acrobat Sign webhook.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: userConfig,
      fullConfigSchema: registration,
      setup: async ({ input }) => {
        const token = randomBytes(32).toString('hex');
        const url = new URL(input.webhookUrl);
        url.searchParams.set('token', token);
        return {
          webhookSetupDocument: [
            '1. Enter the email address of the connected Acrobat Sign user and complete this setup first. Acrobat Sign verifies the URL as soon as you save the webhook.',
            '2. In Acrobat Sign, sign in as an account administrator and open **Account** > **Webhooks**, then add a webhook with scope **Account**.',
            `3. Enter \`${url.href}\` as the URL and keep it private.`,
            '4. Select **Agreement workflow completed** and **Agreement rejected**. Include the agreement information, and leave signed documents out.',
            '5. To stop deliveries, deactivate or delete the webhook.'
          ].join('\n\n'),
          partialWebhookRegistrationPayload: { token }
        };
      },
      finish: async ({ input }) => ({
        webhookRegistrationPayload: parseWithServiceError(
          registration,
          {
            ...input.partialWebhookRegistrationPayload,
            ...input.userWebhookRegistrationPayload
          },
          'Enter the email address of the connected Acrobat Sign user.'
        )
      })
    },
    process: async ctx => {
      const reject = (reason: string, status: number) =>
        skipWebhook(`adobe_sign_webhook_${reason}`, { status });
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST' && request.method !== 'GET') {
        return reject('method_invalid', 405);
      }
      const token = new URL(request.url).searchParams.get('token');
      if (!timingSafeStringEqual(saved.data.token, token)) {
        return reject('token_invalid', 401);
      }
      const clientId = request.headers.get('x-adobesign-clientid');
      if (!clientId) return reject('client_id_missing', 400);
      // Acrobat Sign retries any response that does not echo the client ID, so
      // ignored events are answered here instead of being marked as skipped.
      const accepted = {
        events: [],
        response: { status: 200, headers: { 'X-AdobeSign-ClientId': clientId } }
      };
      if (request.method === 'GET') return accepted;
      let body: unknown;
      try {
        body = JSON.parse(await request.text());
      } catch {
        return reject('body_invalid', 400);
      }
      const parsed = delivery.safeParse(body);
      const event = z.enum(types).safeParse(parsed.data?.event);
      const agreement = parsed.data?.agreement;
      if (!parsed.success || !event.success || !agreement) return accepted;
      return {
        ...accepted,
        events: [
          {
            payload: {
              event: event.data,
              agreementId: agreement.id,
              name: agreement.name ?? null,
              status: agreement.status ?? null,
              actingUserEmail:
                parsed.data.actingUserEmail ?? parsed.data.participantUserEmail ?? null,
              occurredAt: parsed.data.eventDate ?? null
            },
            matchers: [{ userEmail: saved.data.userEmail }],
            idempotencyKey: `${event.data}:${agreement.id}`
          }
        ]
      };
    }
  })
  .routingMatchers(async ({ auth }) => {
    const user = z
      .object({ email: z.string().min(1) })
      .safeParse(await new Client(auth).getUser('me'));
    if (!user.success) {
      throw createApiServiceError('Acrobat Sign did not return the connected user email.');
    }
    return [{ userEmail: user.data.email.toLowerCase() }];
  })
  .build();

export const accountAgreementTriggers = (
  [
    ['AGREEMENT_WORKFLOW_COMPLETED', 'any_agreement_completed', 'Any Agreement Completed'],
    ['AGREEMENT_REJECTED', 'any_agreement_rejected', 'Any Agreement Rejected']
  ] as const
).map(([event, key, name]) =>
  SlateTrigger.create(spec, {
    key,
    name,
    description:
      event === 'AGREEMENT_REJECTED'
        ? 'A recipient rejected any agreement covered by the webhook.'
        : 'Any agreement covered by the webhook was fully completed.'
  })
    .triggerGroup(accountAgreements)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['agreementId'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.event === event;
    })
    .map(async ({ input }) => ({
      type: event === 'AGREEMENT_REJECTED' ? 'agreement.rejected' : 'agreement.completed',
      id: `${input.agreementId}:${event}`,
      output: input
    }))
    .build()
);
