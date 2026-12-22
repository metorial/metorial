import {
  createApiServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import {
  recallWebhookMatcher,
  verificationDigest,
  verificationKey,
  verificationSecretSchema
} from '../lib/webhook-identity';
import { spec } from '../spec';

const setupSchema = z.object({
  signingMode: z
    .enum(['workspace', 'legacy_endpoint'])
    .describe(
      'Use legacy endpoint signing only for accounts created before December 15, 2025.'
    ),
  verificationSecret: verificationSecretSchema,
  previousVerification: z
    .object({
      secret: verificationSecretSchema,
      expiresAt: z.iso
        .datetime({ offset: true })
        .describe('When Recall.ai expires the previous secret (24 hours after rotation).')
    })
    .optional()
    .describe('Previous workspace secret, only during a Recall.ai key rotation.')
});
const maxRotationOverlapMs = 24 * 60 * 60 * 1000;
const id = z.string().min(1).max(256);
const supported = [
  'bot.joining_call',
  'bot.in_waiting_room',
  'bot.in_call_not_recording',
  'bot.recording_permission_allowed',
  'bot.recording_permission_denied',
  'bot.in_call_recording',
  'bot.call_ended',
  'bot.done',
  'bot.fatal',
  'bot.breakout_room_entered',
  'bot.breakout_room_left',
  'bot.breakout_room_opened',
  'bot.breakout_room_closed'
] as const;
const eventName = z.enum(supported);
const occurredAt = z.string().datetime({ offset: true });
const envelope = z.object({
  event: eventName,
  data: z.object({
    data: z.object({
      code: z.string().min(1),
      sub_code: z.string().nullable(),
      updated_at: occurredAt
    }),
    bot: z.object({ id, metadata: z.record(z.string(), z.unknown()) })
  })
});
const outputSchema = z.object({
  event: eventName,
  botId: id,
  statusCode: z.string(),
  statusSubCode: z.string().nullable(),
  occurredAt,
  metadata: z.record(z.string(), z.unknown())
});
const eventSchema = outputSchema.extend({ deliveryId: id });
const acknowledgement = { status: 200, body: '' };
const signatureFormat = /^v1,[A-Za-z0-9+/]{43}=$/;

// https://docs.recall.ai/docs/bot-status-change-events
// https://docs.recall.ai/docs/authenticating-requests-from-recallai
// https://docs.svix.com/receiving/verifying-payloads/how-manual
export const botStatus = triggerGroup(spec, {
  key: 'bot_status',
  name: 'Bot Status',
  description: 'Follow meeting bot lifecycle changes from a Recall.ai workspace.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: setupSchema,
      fullConfigSchema: setupSchema,
      setup: async ctx => ({
        webhookSetupDocument: [
          '1. In the Recall.ai workspace and region you want to monitor, open **Developers → API Keys & Secrets** and create or copy the workspace verification secret.',
          '   For an account created before December 15, 2025, select legacy endpoint signing and use the secret from the endpoint’s details in **Webhooks**. If the endpoint does not exist yet, first create it with a private HTTPS URL you control, then edit that endpoint after completing this setup.',
          '2. Enter the signing mode and signing secret here. Configure the same signing secret on the Recall.ai connection for that workspace. Do not use the REST API key as the signing secret.',
          '3. Finish this setup before saving or testing the callback URL in Recall.ai. An endpoint awaiting setup rejects deliveries.',
          `4. In **Webhooks**, add or edit the endpoint URL: \`${ctx.input.webhookUrl}\`. Subscribe to the desired \`bot.*\` status events from the event catalog.`,
          '5. To rotate a workspace secret, update this registration with the new secret and, optionally, the previous secret and its expiration (24 hours after rotation). Update the connection to use the new secret before the previous one expires.',
          '6. To stop deliveries, disable or delete the endpoint in Recall.ai.'
        ].join('\n'),
        partialWebhookRegistrationPayload: {}
      }),
      finish: async ctx => {
        const parsed = setupSchema.safeParse({
          ...ctx.input.partialWebhookRegistrationPayload,
          ...ctx.input.userWebhookRegistrationPayload
        });
        if (!parsed.success)
          throw createApiServiceError(
            'Enter the Recall.ai signing mode and a valid verification secret.'
          );
        const { signingMode, verificationSecret, previousVerification } = parsed.data;
        if (previousVerification) {
          const remaining = Date.parse(previousVerification.expiresAt) - Date.now();
          if (
            signingMode !== 'workspace' ||
            remaining <= 0 ||
            remaining > maxRotationOverlapMs ||
            verificationDigest(verificationSecret) ===
              verificationDigest(previousVerification.secret)
          )
            throw createApiServiceError(
              'Enter a distinct previous workspace secret with an expiration within the next 24 hours.'
            );
        }
        return { webhookRegistrationPayload: parsed.data };
      }
    },
    process: async ctx => {
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn(`recallai_webhook_${reason}`);
        return skipWebhook(`recallai_webhook_${reason}`, { status, body: '', headers });
      };
      const saved = setupSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST') return skip('method_not_allowed', 405, { Allow: 'POST' });
      const prefix = saved.data.signingMode === 'workspace' ? 'webhook' : 'svix';
      const deliveryId = request.headers.get(`${prefix}-id`);
      const timestamp = request.headers.get(`${prefix}-timestamp`);
      const signatures = request.headers.get(`${prefix}-signature`)?.split(' ') ?? [];
      const v1 = signatures.filter(signature => signatureFormat.test(signature));
      if (
        !deliveryId ||
        !/^[A-Za-z0-9_-]{1,256}$/.test(deliveryId) ||
        !timestamp ||
        !/^\d{1,12}$/.test(timestamp) ||
        !v1.length
      )
        return skip('signature_invalid', 401);
      if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300)
        return skip('timestamp_outside_window', 401);
      const body = Buffer.from(await request.arrayBuffer());
      const signed = Buffer.concat([Buffer.from(`${deliveryId}.${timestamp}.`), body]);
      const { verificationSecret, previousVerification } = saved.data;
      const activeSecrets = [verificationSecret];
      if (
        saved.data.signingMode === 'workspace' &&
        previousVerification &&
        Date.now() < Date.parse(previousVerification.expiresAt)
      )
        activeSecrets.push(previousVerification.secret);
      const matchingSecrets = activeSecrets.filter(secret =>
        v1.some(signature =>
          verifyHmacSignature({
            secret: verificationKey(secret),
            payload: signed,
            signature,
            digest: 'base64',
            prefix: 'v1,'
          })
        )
      );
      if (!matchingSecrets.length) return skip('signature_invalid', 401);

      let raw: unknown;
      try {
        raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
      } catch {
        return skip('body_invalid', 400);
      }
      const tag = z.object({ event: z.string().min(1) }).safeParse(raw);
      if (!tag.success) return skip('payload_invalid', 400);
      if (!eventName.safeParse(tag.data.event).success) return skip('unsupported_event', 200);
      const parsed = envelope.safeParse(raw);
      if (!parsed.success) return skip('payload_invalid', 400);
      const {
        event,
        data: { data: status, bot }
      } = parsed.data;
      // Recall does not include a workspace ID in these envelopes. The verified
      // workspace/endpoint secret binds delivery to this registration.
      return {
        events: [
          {
            payload: {
              deliveryId,
              event,
              botId: bot.id,
              statusCode: status.code,
              statusSubCode: status.sub_code,
              occurredAt: status.updated_at,
              metadata: bot.metadata
            },
            matchers: matchingSecrets.map(secret =>
              recallWebhookMatcher(verificationDigest(secret))
            ),
            idempotencyKey: deliveryId
          }
        ],
        response: acknowledgement
      };
    }
  })
  .routingMatchers(async ctx =>
    ctx.auth.webhookSecretDigest ? [recallWebhookMatcher(ctx.auth.webhookSecretDigest)] : []
  )
  .build();

export const botStatusTriggers = (
  [
    ['bot_join_state_changed', 'Bot Join State Changed', supported.slice(0, 3)],
    [
      'bot_recording_permission_changed',
      'Bot Recording Permission Changed',
      supported.slice(3, 5)
    ],
    ['bot_recording_started', 'Bot Recording Started', ['bot.in_call_recording']],
    ['bot_call_ended', 'Bot Call Ended', ['bot.call_ended']],
    ['bot_done', 'Bot Done', ['bot.done']],
    ['bot_failed', 'Bot Failed', ['bot.fatal']],
    ['bot_breakout_room_changed', 'Bot Breakout Room Changed', supported.slice(9)]
  ] as const
).map(([key, name, events]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(botStatus)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['botId', 'event', 'statusCode', 'statusSubCode'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && events.some(event => event === parsed.data.event);
    })
    .map(async ({ input: { deliveryId, ...output } }) => ({
      type: output.event,
      id: deliveryId,
      output
    }))
    .build()
);
