import { randomBytes } from 'node:crypto';
import {
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { FirefliesClient } from '../lib/client';
import {
  meetingWebhookMatcher,
  signingSecretSchema,
  webhookSecretDigest
} from '../lib/webhook-identity';
import { spec } from '../spec';

const eventTypes = [
  'meeting.transcribed',
  'meeting.summarized',
  'meeting.bot_joined'
] as const;
const deliveryToleranceMs = 5 * 60 * 1000;
const eventSchema = z.object({
  event: z.enum(eventTypes),
  meeting_id: z.string().min(1),
  timestamp: z.number().int().nonnegative(),
  client_reference_id: z.string().optional(),
  reprocessed_at: z.number().int().nonnegative().optional()
});
const outputSchema = z.object({
  meetingId: z.string(),
  deliveryTimestamp: z.number(),
  clientReferenceId: z.string().optional(),
  reprocessedAt: z.number().optional()
});
const emailSchema = z.string().trim().pipe(z.email());
const userConfigSchema = z.object({
  accountEmail: emailSchema.describe(
    'Email address of the Fireflies account that will save the webhook.'
  )
});
const secretSchema = z.object({ signingSecret: signingSecretSchema });
const registrationSchema = userConfigSchema.extend(secretSchema.shape);
const typeSchema = z.object({ event: z.string().min(1) });
const testEventSchema = z.object({
  event: z.literal('test'),
  meeting_id: z.literal('test_00000000')
});
const eventId = (event: z.infer<typeof eventSchema>) =>
  JSON.stringify([event.meeting_id, event.event, event.reprocessed_at ?? null]);

export const meetingEvents = triggerGroup(spec, {
  key: 'meeting_events',
  name: 'Meeting Events',
  description: 'Receive notifications when the bot joins or a transcript or summary is ready.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema,
      fullConfigSchema: registrationSchema,
      setup: async ctx => {
        const signingSecret = randomBytes(16).toString('hex');
        return {
          partialWebhookRegistrationPayload: { signingSecret },
          webhookSetupDocument: [
            'Enter the email of the Fireflies account that will configure this webhook, then finish this setup.',
            'The endpoint does not accept requests until setup is complete. Only then save or test the URL in Fireflies.',
            'Sign in to [Fireflies Webhooks V2](https://app.fireflies.ai/integrations/api/webhook) with that same account. Its API key must be used for the connection.',
            `Set **Webhook URL** to \`${ctx.input.webhookUrl}\` and **Signing Secret** to \`${signingSecret}\`. Enter the same signing secret on the connection. Use this secret only for this webhook.`,
            'Select Meeting Transcribed, Meeting Summarized, or Meeting Bot Joined, then save. Send Test Event checks delivery without emitting a meeting event.',
            'For Enterprise team-wide delivery, configure it while signed in as the Super Admin and connect that same account.',
            'To stop delivery, disable or delete the configuration in Fireflies Webhooks V2.'
          ].join('\n\n')
        };
      },
      finish: async ctx => {
        const secret = parseWithServiceError(
          secretSchema,
          ctx.input.partialWebhookRegistrationPayload,
          'Restart webhook setup to generate a Fireflies signing secret.'
        );
        const recipient = parseWithServiceError(
          userConfigSchema,
          ctx.input.userWebhookRegistrationPayload,
          'Enter the email address of the Fireflies account that will configure this webhook.'
        );
        return {
          webhookRegistrationPayload: {
            ...secret,
            accountEmail: recipient.accountEmail.toLowerCase()
          }
        };
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (
        reason: string,
        status: number,
        body: string,
        headers?: Record<string, string>
      ) => {
        const code = `fireflies_webhook_${reason}`;
        if (status === 200) ctx.info(code);
        else ctx.warn(code);
        return skipWebhook(code, { status, body, headers });
      };
      const registration = registrationSchema.safeParse(webhookRegistrationPayload);
      if (!registration.success)
        return reject('registration_invalid', 500, 'Invalid webhook registration');
      if (request.method !== 'POST')
        return reject('method_not_allowed', 405, 'Method not allowed', { allow: 'POST' });

      const signature = request.headers.get('x-hub-signature');
      if (!signature) return reject('signature_missing', 401, 'Missing signature');
      if (!/^sha256=[a-f0-9]{64}$/.test(signature))
        return reject('signature_malformed', 401, 'Malformed signature');
      const bytes = new Uint8Array(await request.arrayBuffer());
      // Fireflies supplies no account or hook ID in the signed envelope. Require
      // proof of the registration secret on both sides; a typed email alone is not proof.
      if (
        !verifyHmacSignature({
          secret: registration.data.signingSecret,
          payload: bytes,
          signature,
          prefix: 'sha256=',
          digest: 'hex'
        })
      )
        return reject('signature_invalid', 401, 'Invalid signature');

      let payload: unknown;
      try {
        payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      } catch {
        return reject('json_invalid', 400, 'Invalid JSON');
      }
      if (testEventSchema.safeParse(payload).success)
        return { events: [], response: { status: 200, body: '' } };
      const type = typeSchema.safeParse(payload);
      if (!type.success || type.data.event === 'test')
        return reject('envelope_invalid', 400, 'Invalid event envelope');
      if (!eventSchema.shape.event.safeParse(type.data.event).success)
        return reject('event_unsupported', 200, '');
      const event = eventSchema.safeParse(payload);
      if (!event.success) return reject('envelope_invalid', 400, 'Invalid event envelope');
      // The signed timestamp is refreshed for each real delivery attempt.
      if (Math.abs(Date.now() - event.data.timestamp) > deliveryToleranceMs)
        return reject(
          'timestamp_out_of_window',
          401,
          'Delivery timestamp is outside the allowed window'
        );

      return {
        events: [
          {
            payload: event.data,
            matchers: [
              meetingWebhookMatcher(
                registration.data.accountEmail,
                webhookSecretDigest(registration.data.signingSecret)
              )
            ],
            idempotencyKey: eventId(event.data)
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx => {
    if (!ctx.auth.signingSecretDigest) return [];
    const user = await new FirefliesClient(ctx.auth).getUser();
    const email = parseWithServiceError(
      emailSchema,
      user?.email,
      'Fireflies did not return the email of the account that owns this API key.'
    );
    return [meetingWebhookMatcher(email, ctx.auth.signingSecretDigest)];
  })
  .build();

const meetingTrigger = (key: string, name: string, event: (typeof eventTypes)[number]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(meetingEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['meetingId', 'clientReferenceId'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.event === event;
    })
    .map(async ({ input }) => ({
      type: input.event,
      id: eventId(input),
      output: {
        meetingId: input.meeting_id,
        deliveryTimestamp: input.timestamp,
        clientReferenceId: input.client_reference_id,
        reprocessedAt: input.reprocessed_at
      }
    }))
    .build();

export const meetingTranscribed = meetingTrigger(
  'meeting_transcribed',
  'Meeting Transcribed',
  'meeting.transcribed'
);
export const meetingSummarized = meetingTrigger(
  'meeting_summarized',
  'Meeting Summarized',
  'meeting.summarized'
);
export const meetingBotJoined = meetingTrigger(
  'meeting_bot_joined',
  'Meeting Bot Joined',
  'meeting.bot_joined'
);
