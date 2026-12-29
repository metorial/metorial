import { SlateTrigger, triggerGroup } from '@slates/provider';
import { z } from 'zod';
import { ShopifyClient } from '../lib/client';
import { shopifyServiceError } from '../lib/errors';
import { spec } from '../spec';

const numericId = z.string().regex(/^[1-9]\d{0,19}$/);
const shop = z.object({
  id: z.string().regex(/^gid:\/\/shopify\/Shop\/[1-9]\d{0,19}$/),
  myshopifyDomain: z.string().min(1)
});
const output = z.object({
  shopId: shop.shape.id,
  shopDomain: shop.shape.myshopifyDomain,
  productId: numericId,
  productGid: z.string().regex(/^gid:\/\/shopify\/Product\/[1-9]\d{0,19}$/),
  title: z.string(),
  handle: z.string(),
  status: z.string(),
  createdAt: z.iso.datetime({ offset: true })
});
const event = output.extend({ type: z.literal('product.created') });
const reply = <T extends z.ZodRawShape>(data: T) =>
  z.object({
    data: z.object({ shop, ...data }),
    errors: z.array(z.unknown()).max(0).optional(),
    // Shopify can return HTTP 200 and ignore unsupported search filters.
    extensions: z
      .object({
        search: z
          .array(z.object({ warnings: z.array(z.unknown()).max(0).optional() }))
          .optional()
      })
      .optional()
  });
const connection = <T extends z.ZodType>(node: T) =>
  z.object({
    nodes: z.array(node).max(100),
    pageInfo: z.object({ hasNextPage: z.boolean() })
  });
const productPage = reply({
  products: connection(
    z.object({
      id: output.shape.productGid,
      title: output.shape.title,
      handle: output.shape.handle,
      status: output.shape.status,
      createdAt: output.shape.createdAt
    })
  )
});
const orderGid = z.string().regex(/^gid:\/\/shopify\/Order\/[1-9]\d{0,19}$/);
const orderOutput = z.object({
  shopId: shop.shape.id,
  shopDomain: shop.shape.myshopifyDomain,
  orderId: numericId,
  orderGid,
  name: z.string().describe('Order number as shown in the store, such as #1001'),
  createdAt: output.shape.createdAt,
  financialStatus: z.string().nullable(),
  fulfillmentStatus: z.string().nullable(),
  totalAmount: z.string().nullable(),
  currencyCode: z.string().nullable(),
  test: z.boolean()
});
const orderEvent = orderOutput.extend({ type: z.literal('order.created') });
const orderPage = reply({
  orders: connection(
    z.object({
      id: orderGid,
      name: z.string(),
      createdAt: output.shape.createdAt,
      displayFinancialStatus: z.string().nullish(),
      displayFulfillmentStatus: z.string().nullish(),
      currentTotalPriceSet: z
        .object({ shopMoney: z.object({ amount: z.string(), currencyCode: z.string() }) })
        .nullish(),
      test: z.boolean()
    })
  )
});
const checkpoint = z.object({
  shopId: shop.shape.id,
  from: z.int().nonnegative(),
  continuation: z.object({ to: z.int().positive(), afterId: numericId }).nullable()
});
const windowMs = 60 * 60_000;
const indexDelayMs = 5 * 60_000;
const iso = (ms: number) => new Date(ms).toISOString();
const nowSeconds = () => Math.floor(Date.now() / 1000) * 1000;
const eventId = (row: z.infer<typeof event>) => `${row.shopId}:${row.productId}:created`;
const restId = (gid: string) => gid.slice(gid.lastIndexOf('/') + 1);
const clientFor = (ctx: {
  auth: { token: string; shopDomain?: string };
  config: { shopDomain: string; apiVersion: string };
}) =>
  new ShopifyClient({
    token: ctx.auth.token,
    shopDomain: ctx.auth.shopDomain ?? ctx.config.shopDomain,
    apiVersion: ctx.config.apiVersion
  });

const searchFilter = (from: number, to: number, afterId?: string) =>
  `created_at:>='${iso(from)}' created_at:<'${iso(to)}'${afterId ? ` id:>${afterId}` : ''}`;

// https://shopify.dev/docs/api/admin-graphql/latest/queries/products
const readProducts = async (
  client: ShopifyClient,
  from: number,
  to: number,
  afterId?: string
) => {
  const parsed = productPage.safeParse(
    await client.listProductsCreatedInWindow(searchFilter(from, to, afterId))
  );
  if (!parsed.success)
    throw shopifyServiceError(
      'Shopify returned an invalid product listing or denied product access.'
    );
  const { shop, products } = parsed.data.data;
  return { shop, ...products };
};

// https://shopify.dev/docs/api/admin-graphql/latest/queries/orders
const readOrders = async (
  client: ShopifyClient,
  from: number,
  to: number,
  afterId?: string
) => {
  const parsed = orderPage.safeParse(
    await client.listOrdersCreatedInWindow(searchFilter(from, to, afterId))
  );
  if (!parsed.success)
    throw shopifyServiceError(
      'Shopify returned an invalid order listing or denied order access.'
    );
  const { shop, orders } = parsed.data.data;
  return { shop, ...orders };
};

type Context = Parameters<typeof clientFor>[0] & { input: { state: unknown } };
type Page<N> = {
  shop: z.infer<typeof shop>;
  nodes: N[];
  pageInfo: { hasNextPage: boolean };
};

const pollCreated = async <N extends { id: string; createdAt: string }, E>(
  ctx: Context,
  resource: 'product' | 'order',
  read: (
    client: ShopifyClient,
    from: number,
    to: number,
    afterId?: string
  ) => Promise<Page<N>>,
  toEvent: (
    node: N,
    store: z.infer<typeof shop>,
    resourceId: string
  ) => { payload: E; idempotencyKey: string }
) => {
  const current = nowSeconds();
  const client = clientFor(ctx);
  if (ctx.input.state == null) {
    const { shop } = await read(client, current, current + 1000);
    return {
      events: [],
      updatedState: { shopId: shop.id, from: current, continuation: null }
    };
  }

  const parsed = checkpoint.safeParse(ctx.input.state);
  if (!parsed.success)
    throw shopifyServiceError(`The saved ${resource} checkpoint is invalid.`);
  const { shopId, from, continuation } = parsed.data;
  const to = continuation?.to ?? Math.min(current - indexDelayMs, from + windowMs);
  if (
    from > current ||
    (continuation && (to <= from || to > current || to > from + windowMs))
  ) {
    throw shopifyServiceError(`The saved ${resource} polling window is invalid.`);
  }
  if (to <= from) return { events: [] };
  let afterId = continuation?.afterId;
  const events: { payload: E; idempotencyKey: string }[] = [];
  for (let i = 0; i < 5; i++) {
    const { shop, nodes, pageInfo } = await read(client, from, to, afterId);
    if (shop.id !== shopId)
      throw shopifyServiceError('The Shopify connection no longer points to the saved store.');
    for (const node of nodes) {
      const resourceId = restId(node.id);
      const created = Date.parse(node.createdAt);
      if (
        !Number.isFinite(created) ||
        created < from ||
        created >= to ||
        // IDs do not imply order, but the last seen record must not come back.
        // https://shopify.dev/changelog/posts/shopify-ids-are-opaque-strings-and-will-no-longer-imply-order
        resourceId === afterId
      ) {
        throw shopifyServiceError(
          `Shopify returned ${resource}s outside the requested range or order.`
        );
      }
      afterId = resourceId;
      events.push(toEvent(node, shop, resourceId));
    }
    if (!pageInfo.hasNextPage) {
      return { events, updatedState: { shopId, from: to, continuation: null } };
    }
    if (!nodes.length)
      throw shopifyServiceError(`The Shopify ${resource} listing did not advance.`);
  }
  if (!afterId) throw shopifyServiceError(`The Shopify ${resource} listing did not advance.`);
  return { events, updatedState: { shopId, from, continuation: { to, afterId } } };
};

export let productEvents = triggerGroup(spec, {
  key: 'product_events',
  name: 'Product Events',
  description: 'Watch for newly created products in a Shopify store.',
  eventSchema: event
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx =>
      pollCreated(ctx, 'product', readProducts, ({ id, ...product }, store, productId) => {
        const payload = {
          ...product,
          type: 'product.created' as const,
          productGid: id,
          productId,
          shopId: store.id,
          shopDomain: store.myshopifyDomain
        };
        return { payload, idempotencyKey: eventId(payload) };
      })
  })
  .routingMatchers(async ctx => {
    const now = nowSeconds();
    const { shop } = await readProducts(clientFor(ctx), now, now + 1000);
    return [{ shopId: shop.id }];
  })
  .build();

export let productCreated = SlateTrigger.create(spec, {
  key: 'product_created',
  name: 'Product Created',
  description: 'A new product is found in the connected Shopify store.'
})
  .triggerGroup(productEvents)
  .input(event)
  .output(output)
  .eventAttributes(['productId', 'shopId', 'status'])
  .matches(payload => event.safeParse(payload).success)
  .map(async ({ input }) => {
    const { type, ...data } = input;
    return { type, id: eventId(input), output: data };
  })
  .build();

const orderEventId = (row: z.infer<typeof orderEvent>) =>
  `${row.shopId}:order:${row.orderId}:created`;

export let orderEvents = triggerGroup(spec, {
  key: 'order_events',
  name: 'Order Events',
  description: 'Watch for newly created orders in a Shopify store.',
  eventSchema: orderEvent
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx =>
      pollCreated(ctx, 'order', readOrders, (order, store, orderId) => {
        const total = order.currentTotalPriceSet?.shopMoney;
        const payload = {
          type: 'order.created' as const,
          shopId: store.id,
          shopDomain: store.myshopifyDomain,
          orderId,
          orderGid: order.id,
          name: order.name,
          createdAt: order.createdAt,
          financialStatus: order.displayFinancialStatus ?? null,
          fulfillmentStatus: order.displayFulfillmentStatus ?? null,
          totalAmount: total?.amount ?? null,
          currencyCode: total?.currencyCode ?? null,
          test: order.test
        };
        return { payload, idempotencyKey: orderEventId(payload) };
      })
  })
  .routingMatchers(async ctx => {
    const now = nowSeconds();
    const { shop } = await readOrders(clientFor(ctx), now, now + 1000);
    return [{ shopId: shop.id }];
  })
  .build();

export let orderCreated = SlateTrigger.create(spec, {
  key: 'order_created',
  name: 'Order Created',
  description: 'A new order is found in the connected Shopify store.'
})
  .triggerGroup(orderEvents)
  .input(orderEvent)
  .output(orderOutput)
  .eventAttributes(['orderId', 'shopId', 'financialStatus'])
  .matches(payload => orderEvent.safeParse(payload).success)
  .map(async ({ input }) => {
    const { type, ...data } = input;
    return { type, id: orderEventId(input), output: data };
  })
  .build();
