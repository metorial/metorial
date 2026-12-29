import { SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { MagentoClient } from '../lib/client';
import { magentoServiceError } from '../lib/errors';
import { spec } from '../spec';

const pageSize = 50;
const pageBudget = 4;
const endpointSchema = z.object({
  storeUrl: z.string().url(),
  storeCode: z.string().regex(/^[A-Za-z0-9_]+$/)
});
const checkpointSchema = endpointSchema.extend({
  since: z.number().int().nonnegative(),
  scan: z
    .object({ until: z.number().int().nonnegative(), afterId: z.number().int().positive() })
    .optional()
});
// OrderInterface types these getters as `|null`, and REST responses omit null fields.
// https://github.com/magento/magento2/blob/2.4-develop/app/code/Magento/Sales/Api/Data/OrderInterface.php
// https://github.com/magento/magento2/blob/2.4-develop/lib/internal/Magento/Framework/Reflection/DataObjectProcessor.php
const rowSchema = z.object({
  entity_id: z.number().int().positive(),
  store_id: z.number().int().nonnegative().nullish(),
  increment_id: z.string().nullish(),
  status: z.string().nullish(),
  created_at: z.string().regex(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/)
});
const outputSchema = endpointSchema.extend({
  orderId: z.number().int().positive(),
  storeId: z.number().int().nonnegative().nullable(),
  orderNumber: z.string(),
  createdAt: z.string(),
  status: z.string()
});
const eventSchema = outputSchema.extend({ kind: z.literal('order.created') });
type Output = z.infer<typeof outputSchema>;
const eventId = (order: Output) => `${order.storeUrl}:order.created:${order.orderId}`;
const timestamp = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');

function endpoint(config: { storeUrl: string; storeCode: string }) {
  const parsed = endpointSchema.safeParse({
    storeUrl: config.storeUrl,
    storeCode: config.storeCode || 'default'
  });
  if (!parsed.success) throw magentoServiceError('The Magento store URL or code is invalid.');
  const url = new URL(parsed.data.storeUrl);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
    throw magentoServiceError('Use a base HTTPS URL for the Magento store.');
  return {
    storeUrl: url.href.replace(/\/+$/, ''),
    storeCode: parsed.data.storeCode
  };
}

export const orderEvents = triggerGroup(spec, {
  key: 'order_events',
  name: 'Order Events',
  description: 'Watch for new orders visible to the connected Magento account.',
  eventSchema
})
  .routingMatchers(async ctx => [endpoint(ctx.config)])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const identity = endpoint(ctx.config);
      const now = Math.floor(Date.now() / 1000) * 1000;
      const previous = checkpointSchema.safeParse(ctx.input.state);
      if (ctx.input.state != null && !previous.success)
        throw magentoServiceError('The order polling checkpoint is invalid.');
      if (
        !previous.success ||
        previous.data.storeUrl !== identity.storeUrl ||
        previous.data.storeCode !== identity.storeCode
      )
        return { events: [], updatedState: { ...identity, since: now } };

      const { since, scan } = previous.data;
      const until = scan?.until ?? now - 60_000;
      if (scan && until <= since)
        throw magentoServiceError('The order polling window is invalid.');
      if (until <= since) return { events: [] };
      let afterId = scan?.afterId ?? 0;
      const client = new MagentoClient({ ...identity, token: ctx.auth.token });
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];

      // https://developer.adobe.com/commerce/webapi/rest/use-rest/performing-searches/
      // Separate filter groups are ANDed. A fixed time window and keyset avoid
      // skipping rows when earlier IDs disappear between pages.
      for (let page = 0; page < pageBudget; page++) {
        const result = await client.searchOrders({
          filters: [
            { field: 'created_at', value: timestamp(since), conditionType: 'gteq' },
            { field: 'created_at', value: timestamp(until), conditionType: 'lt' },
            { field: 'entity_id', value: String(afterId), conditionType: 'gt' }
          ],
          sortField: 'entity_id',
          sortDirection: 'ASC',
          pageSize,
          currentPage: 1
        });
        const parsed = z.array(rowSchema).max(pageSize).safeParse(result?.items);
        if (!parsed.success)
          throw magentoServiceError('Magento returned an invalid order page.');
        for (const row of parsed.data) {
          const created = Date.parse(`${row.created_at.replace(' ', 'T')}Z`);
          if (row.entity_id <= afterId || !(created >= since && created < until))
            throw magentoServiceError(
              'Magento returned an order outside the requested window.'
            );
          afterId = row.entity_id;
          const payload = {
            ...identity,
            kind: 'order.created' as const,
            orderId: row.entity_id,
            storeId: row.store_id ?? null,
            orderNumber: row.increment_id ?? '',
            createdAt: new Date(created).toISOString(),
            status: row.status ?? ''
          };
          events.push({ payload, idempotencyKey: eventId(payload) });
        }
        if (parsed.data.length < pageSize)
          return { events, updatedState: { ...identity, since: until } };
      }

      return { events, updatedState: { ...identity, since, scan: { until, afterId } } };
    }
  })
  .build();

export const orderCreated = SlateTrigger.create(spec, {
  key: 'order_created',
  name: 'Order Created',
  description: 'Receive a newly created order with its order number and current status.'
})
  .triggerGroup(orderEvents)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['orderId', 'storeId', 'status'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { kind, ...output } }) => ({ type: kind, id: eventId(output), output }))
  .build();
