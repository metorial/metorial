import { createHash, randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import {
  baseUrlSchema,
  createClient,
  webhookIdSchema,
  type webhookSchema
} from '../lib/client';
import { spec } from '../spec';
import { keyIdSchema, verifyTrackingSignature } from './signature';

const bindingHeader = 'x-callback-token';
const hex = z.string().regex(/^[a-f0-9]{64}$/);
const target = z.object({ baseUrl: baseUrlSchema, credential: hex });
const registration = target.extend({
  hookId: webhookIdSchema,
  url: z.string().url(),
  secret: hex
});
const idFromCreate = z.object({ webhook_id: webhookIdSchema });
const iso = z.string().datetime({ offset: true });
const text = z.string().min(1);
const scan = z.object({
  occurred_at: iso,
  carrier_occurred_at: z.string().nullish(),
  description: z.string().nullish(),
  event_code: z.string().nullish(),
  status_code: z.string().nullish(),
  city_locality: z.string().nullish(),
  state_province: z.string().nullish(),
  postal_code: z.string().nullish(),
  country_code: z.string().nullish()
});
const envelope = z.object({
  resource_type: text,
  resource_url: z.string().url(),
  data: z.unknown()
});
const eventSchema = z.object({
  tracking_number: text,
  status_code: text,
  carrier_status_code: z.string().nullish(),
  status_description: z.string().nullish(),
  estimated_delivery_date: z.string().nullish(),
  actual_delivery_date: z.string().nullish(),
  events: z.array(scan)
});
const output = z.object({
  trackingNumber: text,
  statusCode: text,
  carrierStatusCode: z.string().nullish(),
  statusDescription: z.string().nullish(),
  estimatedDeliveryDate: z.string().nullish(),
  actualDeliveryDate: z.string().nullish(),
  scans: z.array(scan)
});
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const identity = (event: z.infer<typeof eventSchema>) =>
  hash(
    JSON.stringify([
      event.tracking_number,
      event.status_code,
      event.carrier_status_code ?? null,
      event.estimated_delivery_date ?? null,
      event.actual_delivery_date ?? null,
      event.events
        .map(row =>
          JSON.stringify([row.occurred_at, row.event_code ?? null, row.status_code ?? null])
        )
        .sort()
    ])
  );
const targetId = (value: z.infer<typeof target>) => `${value.baseUrl}:${value.credential}`;
const connection = (auth: { token: string; baseUrl?: string }, config: unknown) => {
  const client = createClient({ auth, config });
  return {
    client,
    eligible: !auth.token.startsWith('TEST_'),
    binding: { baseUrl: client.baseUrl, credential: hash(auth.token) }
  };
};
const matchesHook = (hook: z.infer<typeof webhookSchema>, url: string, secret: string) => {
  const bindings = hook.headers?.filter(header => header.key.toLowerCase() === bindingHeader);
  const [binding] = bindings ?? [];
  return (
    hook.event === 'track' &&
    hook.url === url &&
    bindings?.length === 1 &&
    binding !== undefined &&
    timingSafeStringEqual(binding.value, secret)
  );
};
const status = (error: unknown) =>
  error &&
  typeof error === 'object' &&
  'data' in error &&
  error.data &&
  typeof error.data === 'object'
    ? Reflect.get(error.data, 'upstreamStatus')
    : undefined;

export const trackingEvents = triggerGroup(spec, {
  key: 'tracking_events',
  name: 'Package Tracking Events',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken != null)
          throw createApiServiceError('Invalid ShipEngine target page.');
        const { client, eligible, binding } = connection(ctx.auth, ctx.config);
        if (!eligible) return { targets: [], nextPageToken: null };
        // The authenticated list verifies eligibility without changing the account.
        try {
          await client.listWebhooks();
        } catch (error) {
          if (status(error) === 403 || status(error) === 404)
            return { targets: [], nextPageToken: null };
          throw error;
        }
        return {
          targets: [
            {
              name: 'Production package tracking',
              webhookTargetIdentifier: targetId(binding),
              webhookTargetPayload: binding,
              metadata: { baseUrl: binding.baseUrl },
              targetOwnership: 'single_user' as const
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const { client, eligible, binding } = connection(ctx.auth, ctx.config);
        const requested = target.safeParse(ctx.input.webhookTargetPayload);
        const url = z.string().url().safeParse(ctx.input.webhookUrl);
        if (
          !eligible ||
          !requested.success ||
          targetId(requested.data) !== targetId(binding) ||
          ctx.input.webhookTargetIdentifier !== targetId(binding)
        )
          throw createApiServiceError(
            'The ShipEngine target does not match this production credential.'
          );
        if (!url.success || !url.data.startsWith('https://'))
          throw createApiServiceError('ShipEngine tracking requires an HTTPS callback URL.');
        if ((await client.listWebhooks()).some(hook => hook.event === 'track'))
          throw createApiServiceError(
            'This ShipEngine account already has a tracking webhook. It was not changed.'
          );
        const secret = randomBytes(32).toString('hex');
        let hookId: string | undefined;
        try {
          const created = idFromCreate.safeParse(
            await client.createTrackingWebhook(url.data, { key: bindingHeader, value: secret })
          );
          if (!created.success)
            throw createApiServiceError(
              'ShipEngine did not return the new tracking webhook ID.'
            );
          hookId = created.data.webhook_id;
          const verified = await client.getWebhook(hookId);
          if (verified.webhook_id !== hookId || !matchesHook(verified, url.data, secret))
            throw createApiServiceError(
              'ShipEngine did not confirm the requested tracking webhook.'
            );
        } catch (error) {
          if (status(error) === 409)
            throw createApiServiceError(
              'ShipEngine already has a tracking webhook. It was not changed.'
            );
          try {
            hookId ??= (await client.listWebhooks()).find(hook =>
              matchesHook(hook, url.data, secret)
            )?.webhook_id;
            if (hookId) await client.deleteWebhook(hookId);
          } catch {
            throw createApiServiceError(
              'ShipEngine registration failed and webhook cleanup could not be confirmed.'
            );
          }
          throw error;
        }
        return {
          webhookRegistrationIdentifier: hookId,
          webhookRegistrationPayload: { ...binding, hookId, url: url.data, secret }
        };
      },
      webhookUnregister: async ctx => {
        const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
        const { client, eligible, binding } = connection(ctx.auth, ctx.config);
        if (!saved.success || !eligible || saved.data.baseUrl !== binding.baseUrl)
          throw createApiServiceError(
            'The saved ShipEngine webhook does not match this production environment.'
          );
        const { hookId, url, secret, credential } = saved.data;
        // A replacement key must see the exact hook before an absence under that key is meaningful.
        const current =
          credential === binding.credential
            ? (await client.listWebhooks()).find(hook => hook.webhook_id === hookId)
            : await client.getWebhook(hookId);
        if (!current) return;
        if (current.webhook_id !== hookId || !matchesHook(current, url, secret))
          throw createApiServiceError(
            'The ShipEngine webhook configuration changed; it was not deleted.'
          );
        try {
          await client.deleteWebhook(hookId);
        } catch (error) {
          if (status(error) !== 404) throw error;
          if ((await client.listWebhooks()).some(hook => hook.webhook_id === hookId))
            throw error;
        }
      }
    },
    process: async ctx => {
      const reject = (reason: string, status: number) => {
        ctx.warn({ message: 'ShipEngine webhook ignored.', reason });
        return skipWebhook(`shipengine_webhook_${reason}`, { status, body: '' });
      };
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('invalid_registration', 500);
      const request = ctx.input.request;
      if (request.method !== 'POST')
        return skipWebhook('shipengine_webhook_method', {
          status: 405,
          headers: { Allow: 'POST' },
          body: ''
        });
      const token = request.headers.get(bindingHeader);
      if (!token || !timingSafeStringEqual(token, saved.data.secret))
        return reject('registration_mismatch', 403);
      const kid = keyIdSchema.safeParse(request.headers.get('x-shipengine-rsa-sha256-key-id'));
      const timestamp = iso.safeParse(request.headers.get('x-shipengine-timestamp'));
      const encoded = request.headers.get('x-shipengine-rsa-sha256-signature');
      if (
        !kid.success ||
        !timestamp.success ||
        !encoded ||
        !/^[A-Za-z0-9+/]{128,2048}={0,2}$/.test(encoded)
      )
        return reject('signature_headers', 404);
      if (Math.abs(Date.now() - Date.parse(timestamp.data)) > 300_000)
        return reject('timestamp_outside_window', 400);
      const signature = Buffer.from(encoded, 'base64');
      if (signature.toString('base64') !== encoded) return reject('signature_headers', 404);
      const body = new Uint8Array(await request.arrayBuffer());
      let verified: boolean;
      try {
        verified = await verifyTrackingSignature(kid.data, timestamp.data, body, signature);
      } catch {
        // A temporary public-key failure is retryable; do not mark it skipped.
        return { events: [], response: { status: 503, body: '' } };
      }
      if (!verified) return reject('signature_invalid', 401);
      let payload: unknown;
      try {
        payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
      } catch {
        return reject('invalid_json', 400);
      }
      const parsed = envelope.safeParse(payload);
      if (!parsed.success) return reject('invalid_envelope', 400);
      if (parsed.data.resource_type !== 'API_TRACK') return reject('unsupported_event', 200);
      if (parsed.data.data == null) return reject('tracking_data_absent', 200);
      const event = eventSchema.safeParse(parsed.data.data);
      if (!event.success) return reject('invalid_tracking_event', 400);
      return {
        // Automatic subscriptions route by the bound registration, not by matchers.
        events: [{ payload: event.data, matchers: [], idempotencyKey: identity(event.data) }],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => []) // Automatic subscriptions route by registration.
  .build();

export const trackingUpdated = SlateTrigger.create(spec, {
  key: 'tracking_updated',
  name: 'Package Tracking Updated'
})
  .triggerGroup(trackingEvents)
  .input(eventSchema)
  .output(output)
  .eventAttributes(['trackingNumber', 'statusCode'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'tracking.updated',
    id: identity(input),
    output: {
      trackingNumber: input.tracking_number,
      statusCode: input.status_code,
      carrierStatusCode: input.carrier_status_code,
      statusDescription: input.status_description,
      estimatedDeliveryDate: input.estimated_delivery_date,
      actualDeliveryDate: input.actual_delivery_date,
      scans: input.events
    }
  }))
  .build();
