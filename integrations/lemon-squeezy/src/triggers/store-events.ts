import { createHash, randomBytes } from 'node:crypto';
import {
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { lemonSqueezyServiceError } from '../lib/errors';
import { spec } from '../spec';

const orderTypes = ['order_created', 'order_refunded'] as const;
const subscriptionTypes = ['subscription_created', 'subscription_updated'] as const;
const enabled = [...orderTypes, ...subscriptionTypes];
const id = z.string().regex(/^[1-9]\d*$/);
const numericId = z.number().int().positive();
const https = z.url().refine(value => {
  const url = new URL(value);
  return url.protocol === 'https:' && !url.username && !url.password && !url.hash;
});
const target = z.object({ storeId: id, testMode: z.boolean() });
const hex = z.string().regex(/^[a-f0-9]{64}$/);
const saved = target.extend({
  hookId: id,
  url: https,
  secret: z.string().regex(/^[a-f0-9]{40}$/),
  creatorFingerprint: hex
});
const store = z.object({
  id,
  type: z.literal('stores'),
  attributes: z.object({ name: z.string().min(1) })
});
const hookIdentity = z.object({ type: z.literal('webhooks'), id });
const hook = hookIdentity.extend({
  attributes: z.object({
    store_id: numericId,
    test_mode: z.boolean(),
    url: https,
    events: z.array(z.string())
  })
});
const page = z.object({
  meta: z.object({
    page: z.object({ currentPage: z.number().int(), lastPage: z.number().int() })
  })
});
const data = z.object({
  id,
  type: z.enum(['orders', 'subscriptions']),
  attributes: z.object({
    store_id: numericId,
    test_mode: z.boolean(),
    customer_id: numericId,
    status: z.string().min(1),
    created_at: z.iso.datetime({ offset: true }),
    updated_at: z.iso.datetime({ offset: true })
  })
});
const incomingData = z.discriminatedUnion('type', [
  data.extend({ type: z.literal('subscriptions') }),
  data.extend({
    type: z.literal('orders'),
    attributes: data.shape.attributes.extend({
      test_mode: z.boolean().optional(),
      first_order_item: z
        .object({ order_id: numericId.optional(), test_mode: z.boolean().optional() })
        .nullish()
    })
  })
]);
const envelope = z.object({ meta: z.object({ event_name: z.string() }), data: z.unknown() });
const event = z.object({ eventName: z.enum(enabled), deliveryId: z.string(), data });
const output = z.object({
  resourceId: id,
  storeId: id,
  customerId: id,
  status: z.string(),
  testMode: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string()
});
const digest = (value: string | Uint8Array) =>
  createHash('sha256').update(value).digest('hex');
const targetId = ({ storeId, testMode }: z.infer<typeof target>) =>
  `${storeId}:${testMode ? 'test' : 'live'}`;
const storeResponse = z.object({ data: store });
const hookResponse = z.object({ data: hook });
const pageNumber = z.number().int().min(1).max(10);

const assertStore = async (client: Client, storeId: string) => {
  const store = parseWithServiceError(
    storeResponse,
    await client.getStore(storeId),
    'Lemon Squeezy returned an invalid store.'
  );
  if (store.data.id !== storeId) throw lemonSqueezyServiceError('The store identity changed.');
};

const matchesHook = (
  entry: z.infer<typeof hook>,
  config: z.infer<typeof target>,
  url: string
) =>
  String(entry.attributes.store_id) === config.storeId &&
  entry.attributes.test_mode === config.testMode &&
  entry.attributes.url === url;

const verifyAbsent = async (client: Client, config: z.infer<typeof saved>, token: string) => {
  // Mode-scoped keys can see the same store. Only the creating key can prove absence.
  if (digest(token) !== config.creatorFingerprint) return false;
  for (let number = 1; number <= 10; number++) {
    const result = parseWithServiceError(
      page.extend({ data: z.array(hookIdentity) }),
      await client.listWebhooks({ storeId: config.storeId, page: number, perPage: 100 }),
      'Lemon Squeezy returned an invalid webhook list.'
    );
    if (result.meta.page.currentPage !== number) return false;
    if (result.data.some(item => item.id === config.hookId)) return false;
    if (number >= result.meta.page.lastPage) return true;
  }
  return false;
};

export const storeEvents = triggerGroup(spec, {
  key: 'store_events',
  name: 'Store Events',
  eventSchema: event,
  selectionSchema: z.object({
    testMode: z.boolean().describe('Use a test-mode API key and receive test events only.')
  })
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        const number =
          ctx.input.pageToken === null
            ? 1
            : parseWithServiceError(
                pageNumber,
                Number(ctx.input.pageToken),
                'Invalid store page.'
              );
        if (ctx.input.pageToken !== null && ctx.input.pageToken !== String(number)) {
          throw lemonSqueezyServiceError('Invalid store page.');
        }
        const selection = parseWithServiceError(
          z.object({ testMode: z.boolean() }),
          ctx.input.selection,
          'Choose live or test events.'
        );
        const client = new Client(ctx.auth);
        const result = parseWithServiceError(
          page.extend({ data: z.array(store) }),
          await client.listStores({ page: number, perPage: 100 }),
          'Lemon Squeezy returned an invalid store list.'
        );
        if (result.meta.page.currentPage !== number)
          throw lemonSqueezyServiceError('Unexpected store page.');
        const more = number < result.meta.page.lastPage;
        if (number === 10 && more) ctx.warn('lemon_squeezy_store_page_limit');
        return {
          targets: [...new Map(result.data.map(entry => [entry.id, entry])).values()].map(
            entry => {
              const config = { storeId: entry.id, testMode: selection.testMode };
              return {
                webhookTargetIdentifier: targetId(config),
                webhookTargetPayload: config,
                targetOwnership: 'multi_user' as const,
                name: `${entry.attributes.name} (${selection.testMode ? 'test' : 'live'})`,
                metadata: config
              };
            }
          ),
          nextPageToken: more && number < 10 ? String(number + 1) : null,
          isPartial: more && number === 10
        };
      },
      webhookRegister: async ctx => {
        const config = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid store target.'
        );
        if (
          ctx.input.webhookTargetIdentifier !== targetId(config) ||
          ctx.input.selection?.testMode !== config.testMode
        ) {
          throw lemonSqueezyServiceError('The store target does not match.');
        }
        const url = parseWithServiceError(
          https,
          ctx.input.webhookUrl,
          'An HTTPS webhook URL is required.'
        );
        const client = new Client(ctx.auth);
        await assertStore(client, config.storeId);
        const secret = randomBytes(20).toString('hex');
        const raw = await client.createWebhook(
          config.storeId,
          url,
          enabled,
          secret,
          config.testMode
        );
        const result = hookResponse.safeParse(raw);
        if (
          !result.success ||
          !matchesHook(result.data.data, config, url) ||
          result.data.data.attributes.events.length !== enabled.length ||
          !enabled.every(name => result.data.data.attributes.events.includes(name))
        ) {
          const created = z.object({ data: hookIdentity }).safeParse(raw);
          if (created.success) await client.deleteWebhook(created.data.data.id);
          throw lemonSqueezyServiceError(
            'The created webhook does not match the requested configuration.'
          );
        }
        const hookId = result.data.data.id;
        return {
          webhookRegistrationIdentifier: `${targetId(config)}:${hookId}`,
          webhookRegistrationPayload: {
            ...config,
            hookId,
            url,
            secret,
            creatorFingerprint: digest(ctx.auth.token)
          }
        };
      },
      webhookUnregister: async ctx => {
        const config = parseWithServiceError(
          saved,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved webhook.'
        );
        const client = new Client(ctx.auth);
        await assertStore(client, config.storeId);
        try {
          const existing = parseWithServiceError(
            hookResponse,
            await client.getWebhook(config.hookId),
            'Lemon Squeezy returned an invalid webhook.'
          ).data;
          if (existing.id !== config.hookId || !matchesHook(existing, config, config.url)) {
            throw lemonSqueezyServiceError(
              'The webhook no longer matches the saved store and endpoint.'
            );
          }
          await client.deleteWebhook(config.hookId);
        } catch (error) {
          if (
            getUpstreamErrorStatus(error) !== 404 ||
            !(await verifyAbsent(client, config, ctx.auth.token))
          )
            throw error;
        }
      }
    },
    process: async ctx => {
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `lemon_squeezy_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const config = saved.safeParse(ctx.input.webhookRegistrationPayload);
      if (!config.success) return skip('registration_invalid', 500);
      const request = ctx.input.request;
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const raw = new Uint8Array(await request.arrayBuffer());
      const signature = request.headers.get('x-signature');
      if (
        !signature ||
        !hex.safeParse(signature).success ||
        !verifyHmacSignature({
          secret: config.data.secret,
          payload: raw,
          signature,
          digest: 'hex'
        })
      ) {
        return skip('signature_invalid', 401);
      }
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('json_invalid', 400);
      }
      const parsed = envelope.safeParse(body);
      if (
        !parsed.success ||
        parsed.data.meta.event_name !== request.headers.get('x-event-name')
      ) {
        return skip('envelope_invalid', 400);
      }
      const type = z.enum(enabled).safeParse(parsed.data.meta.event_name);
      if (!type.success) return skip('event_unsupported', 200);
      const resource = incomingData.safeParse(parsed.data.data);
      if (
        !resource.success ||
        !type.data.startsWith(resource.data.type === 'orders' ? 'order_' : 'subscription_')
      ) {
        return skip('resource_invalid', 400);
      }
      const { id, attributes } = resource.data;
      const { store_id, customer_id, status, created_at, updated_at, test_mode } = attributes;
      // The documented order webhook can omit the order-level flag.
      const orderItem =
        resource.data.type === 'orders'
          ? resource.data.attributes.first_order_item
          : undefined;
      if (
        orderItem?.test_mode !== undefined &&
        (String(orderItem.order_id) !== id ||
          (test_mode !== undefined && test_mode !== orderItem.test_mode))
      ) {
        return skip('identity_mismatch', 403);
      }
      const testMode = test_mode ?? orderItem?.test_mode;
      if (testMode === undefined) return skip('resource_invalid', 400);
      if (targetId({ storeId: String(store_id), testMode }) !== targetId(config.data)) {
        return skip('identity_mismatch', 403);
      }
      // Lemon Squeezy does not sign a delivery timestamp or include an event ID.
      const deliveryId = `${targetId(config.data)}:${digest(raw)}`;
      return {
        events: [
          {
            payload: {
              eventName: type.data,
              deliveryId,
              data: {
                id,
                type: resource.data.type,
                attributes: {
                  store_id,
                  customer_id,
                  status,
                  created_at,
                  updated_at,
                  test_mode: testMode
                }
              }
            },
            idempotencyKey: deliveryId,
            matchers: []
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  // Automatic webhook routing uses the verified registration's store subscriptions.
  .routingMatchers(async () => [])
  .build();

const family = (
  key: string,
  name: string,
  types: readonly string[],
  resource: 'orders' | 'subscriptions'
) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(storeEvents)
    .input(event)
    .output(output)
    .eventAttributes(['resourceId', 'storeId', 'customerId', 'status', 'testMode'])
    .matches(payload => {
      const result = event.safeParse(payload);
      return (
        result.success &&
        result.data.data.type === resource &&
        types.includes(result.data.eventName)
      );
    })
    .map(async ({ input }) => {
      const { id, attributes } = input.data;
      return {
        type: input.eventName.replace('_', '.'),
        id: input.deliveryId,
        output: {
          resourceId: id,
          storeId: String(attributes.store_id),
          customerId: String(attributes.customer_id),
          status: attributes.status,
          testMode: attributes.test_mode,
          createdAt: attributes.created_at,
          updatedAt: attributes.updated_at
        }
      };
    })
    .build();

export const orderEvents = family('order_events', 'Order Events', orderTypes, 'orders');
export const subscriptionEvents = family(
  'subscription_events',
  'Subscription Events',
  subscriptionTypes,
  'subscriptions'
);
