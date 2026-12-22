import {
  createApiServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const websiteId = z.string().uuid();
const config = z.object({
  websiteId: websiteId.describe('Crisp website ID allowed to deliver events'),
  signingSecret: z.string().min(1).max(512).describe('Crisp Plugin Hook signing secret')
});
const eventType = z.enum(['message:send', 'message:received']);
const senderByEvent = { 'message:send': 'user', 'message:received': 'operator' } as const;
const message = z.object({
  website_id: websiteId,
  session_id: z.string().min(1),
  fingerprint: z.number().int().positive(),
  from: z.enum(['user', 'operator']),
  type: z.string().min(1),
  timestamp: z.number().int().nonnegative()
});
const event = z.object({ website_id: websiteId, event: eventType, data: message });
const incomingEvent = event.extend({ data: message.partial({ from: true }) });
const matcher = (site: string) => ({ websiteId: site });
const eventId = (e: z.infer<typeof event>) =>
  `${e.website_id}:${e.event}:${e.data.session_id}:${e.data.fingerprint}`;

// https://docs.crisp.chat/references/web-hooks/v1/#delivery
export const messageEvents = triggerGroup(spec, {
  key: 'message_events',
  name: 'Message Events',
  eventSchema: event
})
  .webhook({
    manualRegistration: {
      userConfigSchema: config,
      fullConfigSchema: config,
      setup: async ctx => ({
        partialWebhookRegistrationPayload: {},
        webhookSetupDocument: `In your Crisp Marketplace plugin's **Settings → Events**, create a Plugin Hook and copy its signing secret. Enter that secret and the connected website ID here and complete setup before saving or testing the hook URL. In Crisp, select \`message:send\` and/or \`message:received\` and save this URL:\n\n${ctx.input.webhookUrl}\n\nThe site must be subscribed to the plugin with read permission for conversation messages. One registration accepts one website. Crisp expects a prompt HTTP 200 response; slow delivery attempts can time out and be retried.`
      }),
      finish: async ctx => {
        const parsed = config.safeParse(ctx.input.userWebhookRegistrationPayload);
        if (!parsed.success) {
          throw createApiServiceError(
            'Enter a valid Crisp website ID and Plugin Hook signing secret.'
          );
        }
        return { webhookRegistrationPayload: parsed.data };
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn(`crisp_webhook_${reason}`);
        return skipWebhook(`crisp_webhook_${reason}`, { status, headers });
      };
      const saved = config.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('invalid_registration', 500);
      if (request.method !== 'POST')
        return reject('method_not_allowed', 405, { Allow: 'POST' });
      const ts = request.headers.get('x-crisp-request-timestamp');
      const signature = request.headers.get('x-crisp-signature');
      if (
        !ts ||
        !/^(?:\d{10}|\d{13})$/.test(ts) ||
        !signature ||
        !/^[a-f0-9]{64}$/.test(signature)
      ) {
        return reject('invalid_signature_headers', 401);
      }
      const emitted = Number(ts) * (ts.length === 10 ? 1000 : 1);
      if (Math.abs(Date.now() - emitted) > 900_000) return reject('stale_signature', 401);
      let raw: string;
      try {
        raw = new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer());
      } catch {
        return reject('invalid_body', 400);
      }
      if (
        !verifyHmacSignature({
          secret: saved.data.signingSecret,
          signature,
          digest: 'hex',
          payload: `[${ts};${raw}]`
        })
      )
        return reject('invalid_signature', 401);
      let body: unknown;
      try {
        body = JSON.parse(raw);
      } catch {
        return reject('invalid_json', 400);
      }
      const envelope = z.object({ website_id: websiteId, event: z.string() }).safeParse(body);
      if (!envelope.success) return reject('invalid_envelope', 400);
      if (envelope.data.website_id !== saved.data.websiteId)
        return reject('wrong_website', 403);
      if (!eventType.safeParse(envelope.data.event).success)
        return reject('unsupported_event', 200);
      const parsed = incomingEvent.safeParse(body);
      if (!parsed.success) return reject('invalid_message', 400);
      if (parsed.data.data.website_id !== saved.data.websiteId)
        return reject('wrong_website', 403);
      const from = senderByEvent[parsed.data.event];
      if (parsed.data.data.from !== undefined && parsed.data.data.from !== from)
        return reject('sender_conflict', 400);
      const payload = { ...parsed.data, data: { ...parsed.data.data, from } };
      return {
        events: [
          {
            payload,
            matchers: [matcher(saved.data.websiteId)],
            idempotencyKey: eventId(payload)
          }
        ],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async ctx => {
    const site = websiteId.safeParse(ctx.config.websiteId);
    if (!site.success)
      throw createApiServiceError('Connect a valid Crisp website to receive messages.');
    const website = await new Client({
      token: ctx.auth.token,
      tier: ctx.auth.tier,
      websiteId: site.data
    }).getWebsite();
    if (website?.website_id !== site.data)
      throw createApiServiceError('Could not verify the connected Crisp website.');
    return [matcher(site.data)];
  })
  .build();

const output = z.object({
  websiteId,
  conversationId: z.string(),
  fingerprint: z.string(),
  sender: message.shape.from,
  messageType: z.string(),
  timestamp: z.number()
});

export const messageTriggers = (
  [
    ['visitor_message', 'Visitor Message', 'message:send', 'message.visitor'],
    ['operator_message', 'Operator Message', 'message:received', 'message.operator']
  ] as const
).map(([key, name, kind, type]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(messageEvents)
    .input(event)
    .output(output)
    .eventAttributes(['websiteId', 'conversationId', 'sender', 'messageType'])
    .matches(payload => {
      const parsed = event.safeParse(payload);
      return (
        parsed.success &&
        parsed.data.event === kind &&
        parsed.data.data.from === senderByEvent[kind]
      );
    })
    .map(async ctx => ({
      type,
      id: eventId(ctx.input),
      output: {
        websiteId: ctx.input.website_id,
        conversationId: ctx.input.data.session_id,
        fingerprint: String(ctx.input.data.fingerprint),
        sender: ctx.input.data.from,
        messageType: ctx.input.data.type,
        timestamp: ctx.input.data.timestamp
      }
    }))
    .build()
);
