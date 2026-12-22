import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const pageBudget = 4;
const orderBudget = 2000;
const ordersUrl = new URL('https://www.remoteretrieval.com/api/v1/orders');
const topics = [
  'order_discovered',
  'payment_status_changed',
  'shipment_status_changed'
] as const;
const statusSchema = z.object({
  paymentStatus: z.string(),
  orderStatus: z.string(),
  sendStatus: z.string(),
  returnStatus: z.string()
});
const checkpointSchema = z.object({
  owner: z.string().min(1),
  sweep: z.number().int().positive(),
  // Highest order ID dropped to stay within the tracking limit.
  floor: z.number().int().positive().optional(),
  cursor: z.string().min(1).max(2048).nullable(),
  recentCursors: z.array(z.string().min(1).max(2048)).max(32),
  entries: z
    .array(
      z.tuple([
        z.number().int().positive(),
        statusSchema,
        z.number().int().positive(),
        z.number().int().positive()
      ])
    )
    .max(orderBudget)
});
const outputSchema = statusSchema.extend({
  orderId: z.number().int().positive(),
  deviceType: z.string(),
  previous: statusSchema.nullable(),
  observedAt: z.iso.datetime()
});
const eventSchema = outputSchema.extend({ topic: z.enum(topics), eventId: z.string().min(1) });
type Status = z.infer<typeof statusSchema>;
type Entry = [status: Status, seenInSweep: number, revision: number];
type Event = z.infer<typeof eventSchema>;

const ownerFor = async (client: Client) => {
  const { email } = await client.validateUser();
  const owner = email.trim().toLowerCase();
  if (!owner) throw createApiServiceError('Remote Retrieval did not return an account email.');
  return owner;
};

const cursorFor = (link: string) => {
  const url = URL.canParse(link, ordersUrl.href) ? new URL(link, ordersUrl) : null;
  const cursors = url?.searchParams.getAll('cursor');
  const cursor = cursors?.[0];
  if (
    !url ||
    url.origin !== ordersUrl.origin ||
    url.pathname !== ordersUrl.pathname ||
    url.username ||
    url.password ||
    url.hash ||
    cursors?.length !== 1 ||
    !cursor ||
    cursor.length > 2048
  ) {
    throw createApiServiceError(
      'Remote Retrieval returned an invalid orders pagination link.'
    );
  }
  return cursor;
};

export const orders = triggerGroup(spec, {
  key: 'orders',
  name: 'Equipment Return Orders',
  description: 'Watch for newly observed orders and changes to payment or shipment status.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const client = new Client({ token: ctx.auth.token });
      const owner = await ownerFor(client);
      const state: z.infer<typeof checkpointSchema> =
        ctx.input.state == null
          ? { owner, sweep: 1, cursor: null, recentCursors: [], entries: [] }
          : parseWithServiceError(
              checkpointSchema,
              ctx.input.state,
              'Invalid Remote Retrieval orders checkpoint.'
            );
      if (state.owner !== owner) {
        throw createApiServiceError(
          'Remote Retrieval account does not match the saved orders checkpoint.'
        );
      }

      const entries = new Map<number, Entry>(
        state.entries.map(([id, status, seenInSweep, revision]): [number, Entry] => [
          id,
          [status, seenInSweep, revision]
        ])
      );
      const events: { payload: Event; idempotencyKey: string }[] = [];
      const seen = new Set<number>();
      const observedAt = new Date().toISOString();
      let { cursor, sweep, recentCursors, floor = 0 } = state;
      for (let page = 0; page < pageBudget; page++) {
        const result = await client.getOrders(cursor ?? undefined);
        for (const order of result.results) {
          const orderId = order.order_id;
          if (!Number.isSafeInteger(orderId) || orderId <= 0) {
            throw createApiServiceError('Remote Retrieval returned an invalid order ID.');
          }
          if (seen.has(orderId)) continue;
          seen.add(orderId);
          const known = entries.get(orderId);
          if (!known && orderId <= floor) continue;
          const status = {
            paymentStatus: order.payment_status.trim(),
            orderStatus: order.order_status.trim(),
            sendStatus: order.shipments.send_status.trim(),
            returnStatus: order.shipments.return_status.trim()
          };
          const previous = known?.[0] ?? null;
          const changes: (typeof topics)[number][] = [];
          if (!previous) {
            if (sweep > 1) changes.push('order_discovered');
          } else {
            if (previous.paymentStatus !== status.paymentStatus)
              changes.push('payment_status_changed');
            if (
              previous.orderStatus !== status.orderStatus ||
              previous.sendStatus !== status.sendStatus ||
              previous.returnStatus !== status.returnStatus
            )
              changes.push('shipment_status_changed');
          }
          const revision = (known?.[2] ?? 0) + (changes.length > 0 || !known ? 1 : 0);
          entries.set(orderId, [status, sweep, revision]);
          for (const topic of changes) {
            const eventId = `${topic}:${orderId}:${sweep}:${revision}`;
            events.push({
              idempotencyKey: eventId,
              payload: {
                ...status,
                orderId,
                previous,
                topic,
                eventId,
                observedAt,
                deviceType: order.shipments.device_type
              }
            });
          }
        }

        if (result.next === null) {
          for (const [id, [, seenInSweep]] of entries) {
            if (seenInSweep < sweep - 1) entries.delete(id);
          }
          cursor = null;
          recentCursors = [];
          sweep++;
          break;
        }
        const next = cursorFor(result.next);
        if (next === cursor || recentCursors.includes(next)) {
          // Restart the incomplete sweep without treating missing orders as absent.
          ctx.warn('remote_retrieval_orders_cursor_cycle');
          cursor = null;
          recentCursors = [];
          break;
        }
        recentCursors = [...recentCursors, next].slice(-32);
        cursor = next;
      }
      if (entries.size > orderBudget) {
        // Order IDs grow, so dropping the lowest keeps new orders observable.
        const oldest = [...entries.keys()]
          .sort((a, b) => a - b)
          .slice(0, entries.size - orderBudget);
        for (const id of oldest) entries.delete(id);
        floor = Math.max(floor, oldest.at(-1) ?? 0);
        ctx.warn('remote_retrieval_orders_tracking_limit');
      }
      return {
        events,
        updatedState: {
          owner,
          cursor,
          sweep,
          recentCursors,
          ...(floor ? { floor } : {}),
          entries: [...entries].map(([id, entry]) => [id, ...entry])
        }
      };
    }
  })
  .routingMatchers(async ctx => [
    { account: await ownerFor(new Client({ token: ctx.auth.token })) }
  ])
  .build();

export const orderTriggers = (
  [
    ['order_discovered', 'Order Discovered', 'order.discovered'],
    ['payment_status_changed', 'Payment Status Changed', 'order.payment_status_changed'],
    ['shipment_status_changed', 'Shipment Status Changed', 'order.shipment_status_changed']
  ] as const
).map(([key, name, type]) =>
  SlateTrigger.create(spec, {
    key,
    name,
    description: `${name} in the connected Remote Retrieval account.`
  })
    .triggerGroup(orders)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['orderId', 'paymentStatus', 'orderStatus'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.topic === key;
    })
    .map(async ctx => ({ type, id: ctx.input.eventId, output: outputSchema.parse(ctx.input) }))
    .build()
);
