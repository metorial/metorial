import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const dayMs = 24 * 60 * 60_000;
const maxPages = 100;
const perPage = 25;
const order = z
  .object({
    order_id: z.number(),
    order_po: z.string().nullish(),
    order_date: z.string().nullish(),
    status: z.string().nullish(),
    total: z.number().nullish(),
    tracking: z.record(z.string(), z.unknown()).nullish()
  })
  .passthrough();
const eventSchema = z.object({ order, previousStatus: z.string().nullable() });
const checkpoint = z.object({
  orders: z.array(z.tuple([z.number(), z.string()])),
  windowDays: z.number().positive().default(30)
});

export const orderEvents = triggerGroup(spec, {
  key: 'order_events',
  name: 'Order Events',
  eventSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.webApiKey) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'The saved FinerWorks checkpoint is invalid.'
            );
      const client = new Client({ ...ctx.auth, ...ctx.config });
      const previous = new Map(state?.orders);
      const read = async (days: number) => {
        const dateFrom = new Date(Date.now() - days * dayMs).toISOString();
        const orders = new Map<number, z.infer<typeof order>>();
        for (let page = 1; page <= maxPages; page++) {
          const response = await client.listOrders({
            date_from: dateFrom,
            per_page: perPage,
            page_number: page
          });
          const rows = parseWithServiceError(
            z.array(order),
            response.orders ?? [],
            'FinerWorks returned an invalid order list.'
          );
          for (const row of rows) orders.set(row.order_id, row);
          if (rows.length < perPage) return orders;
        }
        return null;
      };
      // A busy account gets a shorter window that is kept, so older orders never reappear as new.
      let windowDays = state?.windowDays ?? 30;
      let orders = await read(windowDays);
      while (!orders && windowDays > 1) {
        ctx.warn('finerworks_order_window_narrowed');
        windowDays = Math.max(1, Math.floor(windowDays / 2));
        orders = await read(windowDays);
      }
      if (!orders)
        throw createApiServiceError('The FinerWorks order window exceeded the page limit.');
      const current = new Map<number, string>();
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      for (const row of orders.values()) {
        const status = row.status ?? '';
        current.set(row.order_id, status);
        const before = previous.get(row.order_id);
        if (!state || before === status) continue;
        events.push({
          payload: { order: row, previousStatus: before ?? null },
          idempotencyKey: `${row.order_id}:${before ?? ''}:${status}`
        });
      }
      return { events, updatedState: { orders: [...current], windowDays } };
    }
  })
  .build();

export const orderStatusChanged = SlateTrigger.create(spec, {
  key: 'order_status_changed',
  name: 'Order Placed or Status Changed',
  description: 'A recent order was placed or moved to a different status, such as shipped.'
})
  .triggerGroup(orderEvents)
  .input(eventSchema)
  .output(
    z.object({
      orderId: z.number(),
      orderPo: z.string().optional(),
      orderDate: z.string().optional(),
      status: z.string().optional(),
      previousStatus: z.string().optional(),
      total: z.number().optional(),
      tracking: z.record(z.string(), z.unknown()).optional()
    })
  )
  .eventAttributes(['orderId', 'orderPo', 'status'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { order: row, previousStatus } }) => ({
    type: previousStatus === null ? 'order.created' : 'order.status_changed',
    id: `${row.order_id}:${row.status ?? ''}`,
    output: {
      orderId: row.order_id,
      orderPo: row.order_po ?? undefined,
      orderDate: row.order_date ?? undefined,
      status: row.status ?? undefined,
      previousStatus: previousStatus ?? undefined,
      total: row.total ?? undefined,
      tracking: row.tracking ?? undefined
    }
  }))
  .build();
