import {
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { spec } from '../spec';

const registration = z.object({
  signingSecret: z
    .string()
    .regex(/^whsec_[A-Za-z0-9+/=_-]+$/)
    .describe('The webhook signing secret issued by Resistant AI, starting with whsec_.')
});
const envelope = z.object({
  type: z.string().min(1),
  payload: z.object({
    id: z.string().min(1),
    status: z.string().nullish(),
    analysis_time: z.unknown().optional(),
    query_id: z.string().nullish(),
    result_url: z.string().nullish()
  })
});
const eventSchema = envelope.extend({ deliveryId: z.string() });
const decisionType = 'documents.adaptive_decision.finished';

export const decisionEvents = triggerGroup(spec, {
  key: 'decision_events',
  name: 'Decision Events',
  description: 'Adaptive Decision completions from Resistant Documents.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registration,
      fullConfigSchema: registration,
      setup: async ctx => ({
        webhookSetupDocument: [
          '1. Ask your Resistant AI contact to enable webhooks for your account. This needs a prior agreement and may involve a fee.',
          `2. Give them this callback URL: \`${ctx.input.webhookUrl}\``,
          '3. Enter the signing secret they provide here and in the optional **Webhook Signing Secret** field of the Resistant Documents connection.'
        ].join('\n'),
        partialWebhookRegistrationPayload: {}
      }),
      finish: async ctx => ({
        webhookRegistrationPayload: parseWithServiceError(
          registration,
          {
            ...ctx.input.partialWebhookRegistrationPayload,
            ...ctx.input.userWebhookRegistrationPayload
          },
          'Enter the Resistant AI webhook signing secret, starting with whsec_.'
        )
      })
    },
    // https://developers.resistant.ai/receiving-results/webhooks
    process: async ctx => {
      const skip = (reason: string, status: number) => {
        ctx.warn(`resistant_ai_webhook_${reason}`);
        return skipWebhook(`resistant_ai_webhook_${reason}`, { status, body: '' });
      };
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST') return skip('method_invalid', 405);
      const id = request.headers.get('webhook-id');
      const timestamp = request.headers.get('webhook-timestamp') ?? '';
      const signatures = request.headers.get('webhook-signature')?.split(' ') ?? [];
      if (!id || !/^\d{1,12}$/.test(timestamp)) return skip('signature_invalid', 401);
      if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300)
        return skip('signature_stale', 401);
      const body = Buffer.from(await request.arrayBuffer());
      const payload = Buffer.concat([Buffer.from(`${id}.${timestamp}.`), body]);
      const secret = Buffer.from(saved.data.signingSecret.slice(6), 'base64');
      const verified = signatures.some(signature =>
        verifyHmacSignature({ secret, payload, signature, digest: 'base64', prefix: 'v1,' })
      );
      if (!verified) return skip('signature_invalid', 401);
      let raw: unknown;
      try {
        raw = JSON.parse(body.toString('utf8'));
      } catch {
        return skip('body_invalid', 400);
      }
      const type = envelope.pick({ type: true }).safeParse(raw);
      if (!type.success) return skip('payload_invalid', 400);
      if (type.data.type !== decisionType) return skip('unsupported_event', 200);
      // The docs show placeholder IDs only, so numbers are accepted and kept as strings.
      const rawId = z.union([z.string(), z.number()]).transform(String);
      const event = envelope
        .extend({
          payload: envelope.shape.payload.extend({
            id: rawId.pipe(z.string().min(1)),
            query_id: rawId.nullish()
          })
        })
        .safeParse(raw);
      if (!event.success) return skip('payload_invalid', 400);
      return {
        events: [
          {
            payload: { ...event.data, deliveryId: id },
            matchers: [{ secretDigest: seenEntryKey(saved.data.signingSecret) }],
            idempotencyKey: id
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx =>
    ctx.auth.webhookSecretDigest ? [{ secretDigest: ctx.auth.webhookSecretDigest }] : []
  )
  .build();

export const adaptiveDecisionFinished = SlateTrigger.create(spec, {
  key: 'adaptive_decision_finished',
  name: 'Adaptive Decision Finished',
  description: 'The Adaptive Decision for a submitted document is ready.'
})
  .triggerGroup(decisionEvents)
  .input(eventSchema)
  .output(
    z.object({
      id: z.string().describe('Identifier reported by the event.'),
      submissionId: z.string().nullable().describe('Submission to fetch the decision for.'),
      status: z.string().nullable(),
      queryId: z.string().nullable(),
      resultUrl: z.string().nullable().describe('API path of the full decision result.')
    })
  )
  .eventAttributes(['status'])
  .matches(value => eventSchema.safeParse(value).data?.type === decisionType)
  .map(async ({ input: { deliveryId, type, payload } }) => ({
    id: deliveryId,
    type,
    output: {
      id: payload.id,
      submissionId: payload.result_url?.match(/\/submission\/([^/]+)\//)?.[1] ?? null,
      status: payload.status ?? null,
      queryId: payload.query_id ?? null,
      resultUrl: payload.result_url ?? null
    }
  }))
  .build();
