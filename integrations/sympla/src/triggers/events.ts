import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const minute = 60_000;
const overlap = 30 * minute;
// Accounts with many orders are covered over several polls, continuing at the next event.
const requestBudget = 500;
const text = z.string().nullish();
const order = z.looseObject({
  id: z.string(),
  updated_date: z.string(),
  event_id: text,
  order_status: text,
  order_date: text,
  approved_date: text,
  transaction_type: text,
  order_total_sale_price: z.number().nullish(),
  buyer_first_name: text,
  buyer_last_name: text,
  buyer_email: text,
  discount_code: text
});
const payloadSchema = order.extend({
  eventIdHash: z.string(),
  eventName: z.string().nullable()
});
const stateSchema = z.object({
  through: z.number(),
  seen: z.array(z.tuple([z.string(), z.number()])),
  sweep: z.object({ startedAt: z.number(), next: z.string() }).optional()
});
const eventRow = z.looseObject({ id: z.string(), name: text });
const nextCursor = (body: { pagination?: Record<string, unknown> | null }) => {
  const value = body.pagination?.next_cursor;
  return typeof value === 'string' && value ? value : undefined;
};
// The buyer's government ID number is not needed by this event.
const withoutDocumentNumber = ({ invoice_info, ...row }: z.infer<typeof order>) => {
  if (!invoice_info || typeof invoice_info !== 'object') return row;
  const { doc_number, ...invoiceInfo } = invoice_info as Record<string, unknown>;
  return { ...row, invoice_info: invoiceInfo };
};
const parseUtc = (value: string) => Date.parse(`${value.replace(' ', 'T')}Z`);

// https://developers.sympla.com.br/api-docs
export const eventOrders = triggerGroup(spec, {
  key: 'event_orders',
  name: 'Event Orders',
  description: 'Watch published events for new and updated orders.',
  eventSchema: payloadSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(stateSchema, ctx.input.state, 'Invalid Sympla poll state.');
      const now = Date.now();
      if (!state) return { events: [], updatedState: { through: now, seen: [] } };
      const from = state.through - overlap;
      const startedAt = state.sweep?.startedAt ?? now;
      const client = new Client(ctx.auth.token);

      const events: z.infer<typeof eventRow>[] = [];
      let cursor: string | undefined;
      do {
        const { data } = await client.listCurrentEvents({
          from: new Date(now - 90 * 86_400_000).toISOString().slice(0, 19),
          timezone: 'UTC',
          pageSize: 200,
          // Latest start dates first, so the cap below drops the oldest events.
          sort: 'desc',
          cursor
        });
        events.push(
          ...parseWithServiceError(
            z.array(eventRow),
            data?.data ?? [],
            'Sympla returned an invalid event list.'
          )
        );
        if (events.length > 100) {
          ctx.warn('sympla_events_truncated');
          events.length = 100;
          break;
        }
        cursor = data ? nextCursor(data) : undefined;
      } while (cursor);

      const seen = new Map(state.seen);
      const found: { payload: z.infer<typeof payloadSchema>; idempotencyKey: string }[] = [];
      const resumeAt = events.findIndex(event => event.id === state.sweep?.next);
      let requests = 0;
      let next: string | undefined;
      for (const event of events.slice(Math.max(0, resumeAt))) {
        if (requests >= requestBudget) {
          next = event.id;
          ctx.warn('sympla_orders_continue_next_poll');
          break;
        }
        let pageCursor: string | undefined;
        let pages = 0;
        do {
          if (++pages > 20) {
            ctx.warn('sympla_orders_truncated');
            break;
          }
          requests++;
          const { data } = await client.listCurrentOrders(event.id, pageCursor);
          const rows = parseWithServiceError(
            z.array(z.unknown()),
            data?.data ?? [],
            'Sympla returned an invalid order list.'
          );
          pageCursor = data ? nextCursor(data) : undefined;
          for (const value of rows) {
            const parsed = order.safeParse(value);
            const at = parsed.success ? parseUtc(parsed.data.updated_date) : Number.NaN;
            if (!parsed.success || Number.isNaN(at)) {
              ctx.warn('sympla_order_skipped');
              continue;
            }
            const row = parsed.data;
            if (at < from) {
              pageCursor = undefined;
              continue;
            }
            const key = `${row.id}:${row.order_status ?? ''}`;
            if (seen.has(key)) continue;
            seen.set(key, at);
            found.push({
              idempotencyKey: key,
              payload: {
                ...withoutDocumentNumber(row),
                eventIdHash: event.id,
                eventName: event.name ?? null
              }
            });
          }
        } while (pageCursor);
      }

      return {
        events: found.reverse(),
        updatedState: {
          // The window only advances once every event has been read.
          through: next ? state.through : startedAt,
          seen: [...seen].filter(([, at]) => at >= startedAt - overlap),
          ...(next ? { sweep: { startedAt, next } } : {})
        }
      };
    }
  })
  .build();

export const orderUpdated = SlateTrigger.create(spec, {
  key: 'order_updated',
  name: 'Order Created or Updated',
  description: 'Runs when an order is placed or its status changes.'
})
  .triggerGroup(eventOrders)
  .input(payloadSchema)
  .output(
    z.object({
      orderId: z.string(),
      eventIdHash: z.string(),
      eventName: z.string().nullable(),
      orderStatus: z.string().nullable(),
      orderDate: z.string().nullable(),
      updatedDate: z.string(),
      approvedDate: z.string().nullable(),
      transactionType: z.string().nullable(),
      totalSalePrice: z.number().nullable(),
      buyerFirstName: z.string().nullable(),
      buyerLastName: z.string().nullable(),
      buyerEmail: z.string().nullable(),
      discountCode: z.string().nullable()
    })
  )
  .eventAttributes(['eventIdHash', 'orderStatus'])
  .matches(value => payloadSchema.safeParse(value).success)
  .map(async ({ input }) => ({
    type: 'order.updated',
    id: `${input.id}:${input.order_status ?? ''}`,
    output: {
      orderId: input.id,
      eventIdHash: input.eventIdHash,
      eventName: input.eventName,
      orderStatus: input.order_status ?? null,
      orderDate: input.order_date ?? null,
      updatedDate: input.updated_date,
      approvedDate: input.approved_date ?? null,
      transactionType: input.transaction_type ?? null,
      totalSalePrice: input.order_total_sale_price ?? null,
      buyerFirstName: input.buyer_first_name ?? null,
      buyerLastName: input.buyer_last_name ?? null,
      buyerEmail: input.buyer_email ?? null,
      discountCode: input.discount_code ?? null
    }
  }))
  .build();
