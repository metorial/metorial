import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  createAuthenticatedAxios,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { lodgifyApiError } from '../lib/errors';
import { spec } from '../spec';

const bookingEvents = [
  'booking_new_any_status',
  'booking_new_status_booked',
  'booking_change',
  'booking_status_change_booked',
  'booking_status_change_tentative',
  'booking_status_change_open',
  'booking_status_change_declined'
] as const;
const actions = z.enum([
  ...bookingEvents,
  'guest_message_received',
  'rate_change',
  'availability_change'
]);
const https = z.url({ protocol: /^https$/ });
const target = z.object({ action: actions, credential: z.string().regex(/^[a-f0-9]{64}$/) });
const registration = target.extend({
  hookId: z.string().min(1),
  url: https,
  secret: z.string().min(1)
});
const hook = z.object({ id: z.string().min(1), secret: z.string().min(1) });
const listed = z.array(
  z.object({
    id: z.string().min(1),
    event: z.string(),
    url: z.string().nullish(),
    target_url: z.string().nullish()
  })
);
const identifier = (value: z.infer<typeof target>) => `${value.action}:${value.credential}`;
const fingerprint = (token: string) => createHash('sha256').update(token.trim()).digest('hex');
const sameUrl = (row: z.infer<typeof listed>[number], url: string) =>
  (row.url ?? row.target_url) === url;
const parse = <T extends z.ZodType>(schema: T, value: unknown, subject: string) =>
  parseWithServiceError(schema, value, `Invalid Lodgify ${subject}.`);

export class WebhookClient {
  private readonly http;

  constructor({ token }: { token: string }) {
    this.http = createAuthenticatedAxios({
      baseURL: 'https://api.lodgify.com/webhooks/v1',
      authHeader: { name: 'X-ApiKey', value: token.trim() },
      maxRedirects: 0,
      maxContentLength: 2 * 1024 * 1024,
      timeout: 10_000,
      errorAdapter: lodgifyApiError
    });
  }

  async list() {
    return parse(listed, (await this.http.get('/list')).data, 'webhook list');
  }

  async subscribe(url: string, action: z.infer<typeof actions>): Promise<unknown> {
    return (await this.http.post('/subscribe', { target_url: url, event: action })).data;
  }

  async unsubscribe(id: string) {
    await this.http.delete('/unsubscribe', { data: { id } });
  }
}

const id = z.number().int().positive();
const payload = z
  .object({
    action: actions,
    booking: z
      .object({ id, property_id: id, status: z.string().optional() })
      .passthrough()
      .optional(),
    property_id: id.optional(),
    room_type_ids: z.array(id).optional(),
    thread_uid: z.uuid().optional(),
    message_id: id.optional(),
    inbox_uid: z.string().optional(),
    start: z.string().optional(),
    end: z.string().optional(),
    source: z.string().optional()
  })
  .passthrough()
  .refine(value => {
    if (value.action === 'guest_message_received')
      return !!(value.thread_uid && value.message_id && value.inbox_uid);
    if (value.action === 'rate_change') return !!(value.property_id && value.room_type_ids);
    if (value.action === 'availability_change')
      return !!(value.property_id && value.room_type_ids && value.start && value.end);
    return !!value.booking;
  });
const eventSchema = z.object({ id: z.string(), action: actions, data: payload });
const rejected = (reason: string, status: number, headers?: Record<string, string>) =>
  skipWebhook(`lodgify_webhook_${reason}`, { status, headers, body: '' });

export const lodgifyEvents = triggerGroup(spec, {
  key: 'events',
  name: 'Lodgify events',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw createApiServiceError('Invalid Lodgify page token.');
        await new WebhookClient(ctx.auth).list();
        const credential = fingerprint(ctx.auth.token);
        return {
          targets: actions.options.map(action => ({
            webhookTargetIdentifier: identifier({ action, credential }),
            webhookTargetPayload: { action, credential },
            targetOwnership: 'single_user' as const,
            name: action.replaceAll('_', ' '),
            metadata: { event: action }
          })),
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const saved = parse(target, ctx.input.webhookTargetPayload, 'webhook target');
        if (
          saved.credential !== fingerprint(ctx.auth.token) ||
          identifier(saved) !== ctx.input.webhookTargetIdentifier
        ) {
          throw createApiServiceError(
            'The Lodgify webhook target belongs to a different API key or event.'
          );
        }
        const url = parse(https, ctx.input.webhookUrl, 'HTTPS webhook URL');
        const client = new WebhookClient(ctx.auth);
        // An earlier timed-out create may have reached Lodgify. The callback URL
        // is unique to this target, and its signing secret cannot be read back.
        const previous = (await client.list()).filter(row => sameUrl(row, url));
        if (previous.length > 1 || previous.some(row => row.event !== saved.action)) {
          throw createApiServiceError(
            'The Lodgify webhook URL is already assigned to another subscription.'
          );
        }
        const [stale] = previous;
        if (stale) await client.unsubscribe(stale.id);
        const created = await client.subscribe(url, saved.action);
        const result = hook.safeParse(created);
        if (!result.success) {
          const createdId = z.object({ id: z.string().min(1) }).safeParse(created);
          if (createdId.success) await client.unsubscribe(createdId.data.id);
          throw createApiServiceError(
            'Lodgify did not return a webhook ID and signing secret.'
          );
        }
        try {
          const { id } = result.data;
          const confirmed = (await client.list()).filter(row => row.id === id);
          const [entry] = confirmed;
          if (
            confirmed.length !== 1 ||
            !entry ||
            !sameUrl(entry, url) ||
            entry.event !== saved.action
          ) {
            throw createApiServiceError(
              'Lodgify did not confirm the requested webhook configuration.'
            );
          }
        } catch (error) {
          await client.unsubscribe(result.data.id);
          throw error;
        }
        return {
          webhookRegistrationIdentifier: result.data.id,
          webhookRegistrationPayload: {
            ...saved,
            hookId: result.data.id,
            secret: result.data.secret,
            url
          }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parse(
          registration,
          ctx.input.webhookRegistrationPayload,
          'webhook registration'
        );
        const client = new WebhookClient(ctx.auth);
        const lookup = async () => (await client.list()).find(row => row.id === saved.hookId);
        const row = await lookup();
        if (!row) {
          if (saved.credential !== fingerprint(ctx.auth.token)) {
            throw createApiServiceError(
              'This API key cannot confirm removal of the Lodgify webhook.'
            );
          }
          return;
        }
        if (!sameUrl(row, saved.url) || row.event !== saved.action) {
          throw createApiServiceError(
            'The Lodgify webhook no longer matches the saved subscription.'
          );
        }
        try {
          await client.unsubscribe(saved.hookId);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404 || (await lookup())) throw error;
        }
      }
    },
    process: async ctx => {
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return rejected('registration_invalid', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST') return rejected('method_invalid', 405, { Allow: 'POST' });
      const signature = /^sha256=([a-fA-F0-9]{64})$/.exec(
        request.headers.get('ms-signature') ?? ''
      );
      if (!signature) return rejected('signature_invalid', 401);
      const raw = Buffer.from(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: saved.data.secret,
          payload: raw,
          signature: signature[1]!.toLowerCase(),
          digest: 'hex'
        })
      ) {
        return rejected('signature_invalid', 401);
      }
      let json: unknown;
      try {
        json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return rejected('json_invalid', 400);
      }
      const records = Array.isArray(json) ? json : [json];
      const events = [];
      for (const record of records) {
        const action = z.object({ action: z.string() }).safeParse(record);
        if (!action.success) return rejected('envelope_invalid', 400);
        if (!actions.safeParse(action.data.action).success)
          return rejected('event_unsupported', 200);
        // Each event has its own subscription and signing key.
        if (action.data.action !== saved.data.action)
          return rejected('subscription_mismatch', 403);
        const data = payload.safeParse(record);
        if (!data.success) return rejected('envelope_invalid', 400);
        const eventId =
          data.data.message_id && data.data.thread_uid
            ? `${data.data.thread_uid}:${data.data.message_id}`
            : createHash('sha256').update(JSON.stringify(record)).digest('hex');
        const key = `${data.data.action}:${eventId}`;
        events.push({
          payload: { id: key, action: data.data.action, data: data.data },
          idempotencyKey: key,
          matchers: []
        });
      }
      return { events, response: { status: 200, body: '' } };
    }
  })
  // Automatic webhook delivery routes by the target subscription.
  .routingMatchers(async () => [])
  .build();

const output = z.object({
  action: actions,
  bookingId: id.optional(),
  propertyId: id.optional(),
  threadId: z.uuid().optional(),
  messageId: id.optional(),
  data: payload
});
const families: [string, string, readonly z.infer<typeof actions>[]][] = [
  ['booking_events', 'Booking events', bookingEvents],
  ['guest_message_received', 'Guest message received', ['guest_message_received']],
  ['rate_changed', 'Rate changed', ['rate_change']],
  ['availability_changed', 'Availability changed', ['availability_change']]
];
export const lodgifyTriggers = families.map(([key, name, accepted]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(lodgifyEvents)
    .input(eventSchema)
    .output(output)
    .eventAttributes(['action', 'bookingId', 'propertyId', 'threadId'])
    .matches(candidate => {
      const parsed = eventSchema.safeParse(candidate);
      return (
        parsed.success &&
        parsed.data.action === parsed.data.data.action &&
        accepted.includes(parsed.data.action)
      );
    })
    .map(async ({ input }) => ({
      id: input.id,
      type: `lodgify.${input.action}`,
      output: {
        action: input.action,
        bookingId: input.data.booking?.id,
        propertyId: input.data.property_id ?? input.data.booking?.property_id,
        threadId: input.data.thread_uid,
        messageId: input.data.message_id,
        data: input.data
      }
    }))
    .build()
);
