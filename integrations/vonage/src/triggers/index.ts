import { createHash } from 'node:crypto';
import {
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { spec } from '../spec';

const config = z.object({
  applicationId: z.uuid().describe('Application ID of the Vonage Messages application.'),
  apiKey: z
    .string()
    .regex(/^[A-Za-z0-9]+$/)
    .max(64)
    .describe('Account API key for the application.'),
  signingSecret: z
    .string()
    .min(4)
    .max(1024)
    .describe('Signature secret from the Vonage Dashboard, not the API secret.')
});
const claims = z.object({
  iss: z.literal('Vonage'),
  iat: z.number().int().positive(),
  jti: z.string().min(1),
  api_key: z.string(),
  application_id: z.uuid(),
  payload_hash: z.string().regex(/^[a-f0-9]{64}$/i)
});
const message = z
  .object({
    message_uuid: z.string().min(1),
    channel: z.string().min(1),
    timestamp: z.iso.datetime({ offset: true }),
    from: z.string().min(1),
    to: z.string().min(1),
    status: z.string().min(1).optional(),
    message_type: z.string().min(1).optional()
  })
  .passthrough();
const eventSchema = message.extend({
  kind: z.enum(['received', 'status'])
});
const matcher = (apiKey: string, applicationId: string) => ({
  apiKey,
  applicationId: applicationId.toLowerCase()
});
const skip = (reason: string, status: number, headers?: Record<string, string>) =>
  skipWebhook(`vonage_webhook_${reason}`, { status, headers });

export const messageEvents = triggerGroup(spec, {
  key: 'messages',
  name: 'Messages Events',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: config,
      fullConfigSchema: config,
      setup: async ctx => ({
        partialWebhookRegistrationPayload: {},
        webhookSetupDocument: [
          'Use a Vonage connection authenticated with the API key, secret and matching application JWT credentials.',
          'In the Vonage Dashboard, find the account API key and its separate signature secret, then find the application ID. Save these here before saving or testing the webhook in Vonage.',
          `In the dedicated application's Messages capability settings, set both **Inbound URL** and **Status URL** to \`${ctx.input.webhookUrl}\`. The application has one URL for each, so do not replace a callback another service needs.`,
          'Use the Messages API with application JWT authentication. This setup does not receive legacy SMS API or account-level callbacks. Remove these URLs in Vonage when you stop using the callback.',
          'After replacing the API key, API secret or signature secret, run this webhook setup again.'
        ].join('\n\n')
      }),
      finish: async ctx => ({
        webhookRegistrationPayload: parseWithServiceError(
          config,
          ctx.input.userWebhookRegistrationPayload,
          'Provide the Vonage application ID, account API key, and webhook signature secret.'
        )
      })
    },
    process: async ctx => {
      const saved = config.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const authorization = request.headers.get('authorization');
      // Vonage can retry temporarily unsigned callbacks, per its signed webhooks documentation.
      if (!authorization) return { events: [], response: { status: 503 } };
      const parts = /^Bearer ([\w-]+)\.([\w-]+)\.([\w-]{43})$/i.exec(authorization);
      const [, header, data, signature] = parts ?? [];
      if (!header || !data || !signature) return skip('signature_invalid', 401);
      if (
        !verifyHmacSignature({
          secret: saved.data.signingSecret,
          payload: `${header}.${data}`,
          signature: Buffer.from(signature, 'base64url').toString('base64'),
          digest: 'base64'
        })
      )
        return skip('signature_invalid', 401);
      let verified: z.infer<typeof claims>;
      const decode = (bytes: Uint8Array) =>
        JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
      try {
        if (
          !z
            .object({ alg: z.literal('HS256'), typ: z.literal('JWT') })
            .safeParse(decode(Buffer.from(header, 'base64url'))).success
        )
          return skip('signature_invalid', 401);
        const parsed = claims.safeParse(decode(Buffer.from(data, 'base64url')));
        if (!parsed.success) return skip('claims_invalid', 401);
        verified = parsed.data;
      } catch {
        return skip('claims_invalid', 401);
      }
      if (Math.abs(Math.floor(Date.now() / 1000) - verified.iat) > 300)
        return skip('timestamp_invalid', 401);
      if (
        verified.api_key !== saved.data.apiKey ||
        verified.application_id.toLowerCase() !== saved.data.applicationId.toLowerCase()
      )
        return skip('target_mismatch', 403);
      let raw: Buffer;
      try {
        raw = Buffer.from(await request.arrayBuffer());
      } catch {
        return skip('body_unreadable', 400);
      }
      if (
        !timingSafeStringEqual(
          createHash('sha256').update(raw).digest('hex'),
          verified.payload_hash.toLowerCase()
        )
      )
        return skip('body_hash_invalid', 401);
      let content: unknown;
      try {
        content = decode(raw);
      } catch {
        return skip('json_invalid', 400);
      }
      const parsed = message.safeParse(content);
      if (!parsed.success) return skip('envelope_invalid', 400);
      // Some inbound payloads, including Vonage's documented SMS example, omit message_type.
      if (
        !parsed.data.status &&
        !parsed.data.message_type &&
        ![
          'text',
          'image',
          'audio',
          'video',
          'file',
          'location',
          'button',
          'reply',
          'custom',
          'vcard',
          'sticker',
          'interactive'
        ].some(key => parsed.data[key] != null)
      )
        return skip('event_unsupported', 200);
      const payload = {
        ...parsed.data,
        kind: parsed.data.status ? ('status' as const) : ('received' as const)
      };
      return {
        response: { status: 200 },
        events: [
          {
            payload,
            matchers: [matcher(verified.api_key, verified.application_id)],
            idempotencyKey: eventId(payload)
          }
        ]
      };
    }
  })
  .routingMatchers(async ({ auth }) =>
    auth.applicationId && auth.privateKey ? [matcher(auth.apiKey, auth.applicationId)] : []
  )
  .build();

const eventId = (event: z.infer<typeof eventSchema>) =>
  JSON.stringify([
    event.message_uuid,
    event.status ?? null,
    event.status ? event.timestamp : null
  ]);
const output = z.object({
  messageId: z.string(),
  channel: z.string(),
  timestamp: z.string(),
  status: z.string().optional(),
  from: z.string(),
  to: z.string(),
  payload: message
});
const messageTrigger = (kind: 'received' | 'status', key: string, name: string) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(messageEvents)
    .authMethods(['api_key_jwt'])
    .input(eventSchema)
    .output(output)
    .eventAttributes(['messageId', 'channel', 'status'])
    .matches(payload => eventSchema.safeParse(payload).data?.kind === kind)
    .map(async ({ input: { kind: _kind, ...payload } }) => ({
      type: kind === 'received' ? 'message.received' : 'message.status_changed',
      id: eventId({ ...payload, kind }),
      output: {
        messageId: payload.message_uuid,
        channel: payload.channel,
        timestamp: payload.timestamp,
        status: payload.status,
        from: payload.from,
        to: payload.to,
        payload
      }
    }))
    .build();

export const triggers = [
  messageTrigger('received', 'message_received', 'Message Received'),
  messageTrigger('status', 'message_status_changed', 'Message Status Changed')
];
