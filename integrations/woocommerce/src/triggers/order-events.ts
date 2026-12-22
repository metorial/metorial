import { createHash, randomBytes } from 'node:crypto';
import {
  getUpstreamErrorStatus,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { WooCommerceClient } from '../lib/client';
import { woocommerceServiceError } from '../lib/errors';
import { spec } from '../spec';

const topic = 'order.created';
const id = z.number().int().positive();
const target = z.object({ storeUrl: z.string().refine(value => siteUrl(value) === value) });
const homeUrlSchema = z.string().refine(value => normalizeHomeUrl(value) !== null);
const systemStatus = z.object({ environment: z.object({ home_url: homeUrlSchema }) });
const registration = target.extend({
  hookId: id,
  destination: z.string().refine(value => httpsUrl(value)?.href === value),
  secret: z.string().regex(/^[a-f0-9]{64}$/),
  // Registrations created before discovery matched only their saved HTTPS API base.
  homeUrl: homeUrlSchema.optional()
});
const hookIdentity = z.object({ id });
const hook = hookIdentity.extend({
  name: z.string(),
  topic: z.string(),
  status: z.string(),
  delivery_url: z.string()
});
const order = z.object({
  id,
  number: z.string(),
  status: z.string(),
  currency: z.string(),
  total: z.string(),
  date_created_gmt: z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/)
});
const outputSchema = target.extend({
  orderId: id,
  orderNumber: z.string(),
  status: z.string(),
  currency: z.string(),
  total: z.string(),
  createdAt: z.string().datetime()
});
const eventSchema = outputSchema.extend({ kind: z.literal(topic) });
type Output = z.infer<typeof outputSchema>;
const eventId = (order: Output) => `${order.storeUrl}:${topic}:${order.orderId}`;
const managedName = (url: string) =>
  `Order notifications ${createHash('sha256').update(url).digest('hex')}`;

function httpsUrl(value: string) {
  const parsed = z.string().url().safeParse(value);
  if (!parsed.success) return null;
  const url = new URL(parsed.data);
  return url.protocol === 'https:' && !url.username && !url.password && !url.hash ? url : null;
}

function siteUrl(value: string) {
  const url = httpsUrl(value);
  return url && !url.search ? url.href.replace(/\/+$/, '') : null;
}

function normalizeHomeUrl(value: string) {
  const parsed = z.string().url().safeParse(value);
  if (!parsed.success) return null;
  const url = new URL(parsed.data);
  if (
    (url.protocol !== 'https:' && url.protocol !== 'http:') ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    return null;
  return url.href.replace(/\/+$/, '');
}

function matchesHomeUrl(source: string | null, homeUrl: string) {
  const normalized = normalizeHomeUrl(source ?? '');
  if (!normalized) return false;
  // WordPress upgrades an HTTP home option when is_ssl() is true. Preserve
  // the discovered authority/path (including any explicit port).
  return (
    normalized === normalizeHomeUrl(homeUrl) ||
    normalized === normalizeHomeUrl(homeUrl.replace(/^http:/i, 'https:'))
  );
}

function webhookClient(
  identity: { storeUrl: string },
  auth: { consumerKey: string; consumerSecret: string }
) {
  // All lifecycle calls are tied to the configured HTTPS API base. The
  // provider's advertised home URL is never used as a request target.
  return new WooCommerceClient({ ...auth, ...identity, maxRedirects: 0 });
}

function site(value: string) {
  const storeUrl = siteUrl(value);
  if (!storeUrl) throw woocommerceServiceError('Use the WooCommerce store’s base HTTPS URL.');
  return { storeUrl };
}

function sameHook(value: z.infer<typeof hook>, url: string) {
  return (
    value.delivery_url === url && value.topic === topic && value.name === managedName(url)
  );
}

export const orderEvents = triggerGroup(spec, {
  key: 'order_events',
  name: 'Order Events',
  description: 'Receive new-order notifications from the connected WooCommerce store.',
  eventSchema
})
  // Automatic webhook delivery is routed through target subscriptions.
  .routingMatchers(async () => [])
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw woocommerceServiceError(
            'WooCommerce order notifications have only one target.'
          );
        const target = site(ctx.config.storeUrl);
        const client = webhookClient(target, ctx.auth);
        try {
          const result = await client.listWebhooks({ per_page: 1 });
          if (!z.array(hookIdentity).safeParse(result).success)
            throw woocommerceServiceError('WooCommerce returned an invalid webhook list.');
        } catch (error) {
          if ([403, 404].includes(getUpstreamErrorStatus(error) ?? 0))
            return { targets: [], nextPageToken: null };
          throw error;
        }
        return {
          targets: [
            {
              webhookTargetIdentifier: target.storeUrl,
              name: 'WooCommerce store',
              metadata: target,
              webhookTargetPayload: target,
              targetOwnership: 'multi_user'
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const identity = site(ctx.config.storeUrl);
        const saved = target.safeParse(ctx.input.webhookTargetPayload);
        const url = httpsUrl(ctx.input.webhookUrl);
        if (
          !saved.success ||
          saved.data.storeUrl !== identity.storeUrl ||
          ctx.input.webhookTargetIdentifier !== identity.storeUrl ||
          !url
        )
          throw woocommerceServiceError(
            'The WooCommerce store or notification URL is invalid.'
          );
        const destination = url.href;
        const name = managedName(destination);
        const secret = randomBytes(32).toString('hex');
        const client = webhookClient(identity, ctx.auth);
        const status = systemStatus.safeParse(
          await client.getSystemStatus('environment.home_url')
        );
        if (!status.success)
          throw woocommerceServiceError(
            'WooCommerce did not report a valid WordPress home URL.'
          );
        const existing = z
          .array(hook)
          .safeParse(await client.listWebhooks({ search: name, per_page: 2 }));
        if (!existing.success || existing.data.length >= 2)
          throw woocommerceServiceError(
            'WooCommerce could not verify a unique order webhook.'
          );
        const found = existing.data.find(value => value.name === name);
        if (found && !sameHook(found, destination))
          throw woocommerceServiceError(
            'An existing WooCommerce order webhook does not match this destination.'
          );
        const raw: unknown = found
          ? await client.updateWebhook(found.id, { secret, status: 'active' })
          : await client.createWebhook({
              name,
              topic,
              status: 'active',
              delivery_url: destination,
              secret
            });
        const created = hook.safeParse(raw);
        if (
          !created.success ||
          !sameHook(created.data, destination) ||
          created.data.status !== 'active' ||
          (found && created.data.id !== found.id)
        ) {
          const createdId = hookIdentity.safeParse(raw);
          if (!found && createdId.success) await client.deleteWebhook(createdId.data.id);
          throw woocommerceServiceError(
            'WooCommerce did not return the requested active order webhook.'
          );
        }
        return {
          webhookRegistrationIdentifier: String(created.data.id),
          webhookRegistrationPayload: {
            ...identity,
            destination,
            hookId: created.data.id,
            secret,
            homeUrl: status.data.environment.home_url
          }
        };
      },
      webhookUnregister: async ctx => {
        const identity = site(ctx.config.storeUrl);
        const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
        if (!saved.success || saved.data.storeUrl !== identity.storeUrl)
          throw woocommerceServiceError(
            'The saved order webhook does not belong to this WooCommerce store.'
          );
        const { hookId, destination } = saved.data;
        const client = webhookClient(identity, ctx.auth);
        try {
          const current = hook.safeParse(await client.getWebhook(hookId));
          if (
            !current.success ||
            current.data.id !== hookId ||
            !sameHook(current.data, destination)
          )
            throw woocommerceServiceError('The saved WooCommerce webhook no longer matches.');
          await client.deleteWebhook(hookId);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
          const confirmation = z
            .array(hookIdentity)
            .safeParse(await client.listWebhooks({ include: [hookId], per_page: 1 }));
          if (!confirmation.success || confirmation.data.length !== 0) throw error;
        }
      }
    },
    process: async ctx => {
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn(`WooCommerce order notification ignored: ${reason}`);
        return skipWebhook(`woocommerce_webhook_${reason}`, { status, headers, body: '' });
      };
      if (!saved.success) return reject('invalid_registration', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST') return reject('invalid_method', 405, { Allow: 'POST' });
      const raw = new Uint8Array(await request.arrayBuffer());
      const { secret, hookId, storeUrl } = saved.data;
      // The REST create ping is unsigned form data and creates no event.
      if (raw.length <= 40 && new TextDecoder().decode(raw) === `webhook_id=${hookId}`)
        return { events: [], response: { status: 200, body: '' } };
      const signature = request.headers.get('x-wc-webhook-signature');
      if (
        !signature ||
        !/^[A-Za-z0-9+/]{43}=$/.test(signature) ||
        !verifyHmacSignature({ secret, signature, digest: 'base64', payload: raw })
      )
        return reject('invalid_signature', 401);
      if (
        request.headers.get('x-wc-webhook-id') !== String(hookId) ||
        !matchesHomeUrl(
          request.headers.get('x-wc-webhook-source'),
          saved.data.homeUrl ?? storeUrl
        )
      )
        return reject('wrong_identity', 403);
      if (request.headers.get('x-wc-webhook-topic') !== topic)
        return reject('wrong_topic', 403);
      let decoded: unknown;
      try {
        decoded = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return reject('invalid_json', 400);
      }
      const parsed = order.safeParse(decoded);
      if (!parsed.success) return reject('invalid_order', 400);
      const row = parsed.data;
      const created = Date.parse(`${row.date_created_gmt}Z`);
      if (!Number.isFinite(created)) return reject('invalid_order', 400);
      const payload = {
        kind: topic,
        storeUrl,
        orderId: row.id,
        orderNumber: row.number,
        status: row.status,
        currency: row.currency,
        total: row.total,
        createdAt: new Date(created).toISOString()
      };
      return {
        // WooCommerce signs the order body but not the delivery ID or a send
        // timestamp. The signed, immutable order ID deduplicates creations.
        events: [{ payload, idempotencyKey: eventId(payload), matchers: [] }],
        response: { status: 200, body: '' }
      };
    }
  })
  .build();

export const orderCreated = SlateTrigger.create(spec, {
  key: 'order_created',
  name: 'Order Created',
  description: 'Receive new WooCommerce orders with their number, status, and total.'
})
  .triggerGroup(orderEvents)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['orderId', 'status', 'currency'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { kind, ...output } }) => ({ type: kind, id: eventId(output), output }))
  .build();
