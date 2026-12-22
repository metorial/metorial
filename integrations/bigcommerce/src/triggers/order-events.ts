import { SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { bigcommerceServiceError } from '../lib/errors';
import { spec } from '../spec';

const pageSize = 50;
const pageBudget = 4;
const storeSchema = z.string().regex(/^[a-z0-9]+$/i);
const checkpointSchema = z.object({
  storeHash: storeSchema,
  since: z.number().int().nonnegative(),
  scan: z
    .object({ until: z.number().int().nonnegative(), afterId: z.number().int().positive() })
    .optional()
});
const rowSchema = z.object({
  id: z.number().int().positive(),
  date_created: z.string().refine(value => Number.isFinite(Date.parse(value))),
  status_id: z.number().int().nonnegative(),
  channel_id: z.number().int().nonnegative().optional()
});
const outputSchema = z.object({
  storeHash: storeSchema,
  orderId: z.number().int().positive(),
  createdAt: z.string(),
  statusId: z.number().int().nonnegative(),
  channelId: z.number().int().nonnegative().optional()
});
const eventSchema = outputSchema.extend({ kind: z.literal('order.created') });
type Output = z.infer<typeof outputSchema>;
const eventId = (order: Output) => `${order.storeHash}:order.created:${order.orderId}`;

function storeIdentity(value: string) {
  const parsed = storeSchema.safeParse(value);
  if (!parsed.success) throw bigcommerceServiceError('The BigCommerce store hash is invalid.');
  return parsed.data;
}

export const orderEvents = triggerGroup(spec, {
  key: 'order_events',
  name: 'Order Events',
  description: 'Watch for new orders in the connected store.',
  eventSchema
})
  .routingMatchers(async ctx => [{ storeHash: storeIdentity(ctx.config.storeHash) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const storeHash = storeIdentity(ctx.config.storeHash);
      const now = Math.floor(Date.now() / 1000) * 1000;
      const previous = checkpointSchema.safeParse(ctx.input.state);
      if (ctx.input.state != null && !previous.success)
        throw bigcommerceServiceError('The order polling checkpoint is invalid.');
      if (!previous.success || previous.data.storeHash !== storeHash)
        return { events: [], updatedState: { storeHash, since: now } };

      const { since, scan } = previous.data;
      const until = scan?.until ?? now - 60_000;
      if (scan && until <= since)
        throw bigcommerceServiceError('The order polling window is invalid.');
      if (until <= since) return { events: [] };
      let afterId = scan?.afterId ?? 0;
      const client = new Client({ token: ctx.auth.token, storeHash });
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];

      // https://docs.bigcommerce.com/developer/api-reference/rest/admin/management/orders/get-orders
      // Use ID keyset pagination with a fixed creation window. Pad the request by a
      // second and enforce [since, until) locally so boundary inclusion is unambiguous.
      for (let page = 0; page < pageBudget; page++) {
        const result = await client.listOrders({
          sort: 'id:asc',
          limit: pageSize,
          min_id: afterId + 1,
          min_date_created: new Date(since - 1000).toISOString(),
          max_date_created: new Date(until).toISOString()
        });
        const parsed = z.array(rowSchema).max(pageSize).safeParse(result);
        if (!parsed.success)
          throw bigcommerceServiceError('BigCommerce returned an invalid order page.');
        for (const row of parsed.data) {
          if (row.id <= afterId)
            throw bigcommerceServiceError('BigCommerce did not return orders in ID order.');
          afterId = row.id;
          const created = Date.parse(row.date_created);
          if (created < since || created >= until) continue;
          const payload = {
            kind: 'order.created' as const,
            storeHash,
            orderId: row.id,
            createdAt: new Date(created).toISOString(),
            statusId: row.status_id,
            channelId: row.channel_id
          };
          events.push({ payload, idempotencyKey: eventId(payload) });
        }
        if (parsed.data.length < pageSize)
          return { events, updatedState: { storeHash, since: until } };
      }

      return { events, updatedState: { storeHash, since, scan: { until, afterId } } };
    }
  })
  .build();

export const orderCreated = SlateTrigger.create(spec, {
  key: 'order_created',
  name: 'Order Created',
  description: 'Receive a newly created order, including its current status and sales channel.'
})
  .triggerGroup(orderEvents)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['orderId', 'statusId', 'channelId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { kind, ...output } }) => ({ type: kind, id: eventId(output), output }))
  .build();
