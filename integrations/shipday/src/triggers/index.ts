import { createHash } from 'node:crypto';
import { createApiServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { ShipdayClient } from '../lib/client';
import { spec } from '../spec';

const terminal = z.enum(['ALREADY_DELIVERED', 'FAILED_DELIVERY']);
const id = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const eventSchema = z.object({
  orderId: id,
  orderNumber: z.string().min(1),
  companyId: id,
  status: terminal,
  occurredAt: z.string().datetime()
});
const sourceRow = z.object({
  orderId: id,
  orderNumber: z.string().min(1),
  companyId: id,
  status: terminal,
  placementTime: z.string(),
  deliveryTime: z.string().nullish(),
  failedDeliveryTime: z.string().nullish()
});
const milliseconds = z.number().int().min(0).max(253_402_300_798_999);
const sliceSchema = z.tuple([milliseconds, milliseconds]);
const stateSchema = z.object({
  companyId: id.optional(),
  through: milliseconds,
  scan: z
    .object({
      until: milliseconds,
      status: terminal,
      pending: z.array(sliceSchema).min(1).max(32)
    })
    .optional()
});
const day = 86_400_000;
type Slice = z.infer<typeof sliceSchema>;
type Event = z.infer<typeof eventSchema>;
const fingerprint = (token: string) => createHash('sha256').update(token).digest('hex');
const key = (event: Event) =>
  `${event.companyId}:${event.orderId}:${event.status}:${event.occurredAt}`;
const parseUtc = (value: string | null | undefined) => {
  const parsed = z.string().datetime({ offset: true }).safeParse(value);
  if (!parsed.success || !Number.isFinite(Date.parse(parsed.data)))
    throw createApiServiceError(
      'Shipday returned a terminal order without a valid placement or outcome time.'
    );
  return Date.parse(parsed.data);
};

const readSlice = async (
  client: ShipdayClient,
  orderStatus: z.infer<typeof terminal>,
  [lo, hi]: Slice,
  through: number,
  until: number
): Promise<Event[] | null> => {
  const rowsSeen = new Set<number>();
  const accepted: Event[] = [];
  // The provider filters by placement time. Pad both bounds and keep only the
  // exact inclusive slice locally so adjacent slices neither drop nor duplicate a boundary.
  const startTime = new Date(Math.max(0, lo - 1)).toISOString();
  const endTime = new Date(hi + 1).toISOString();
  for (let page = 0; page <= 10; page++) {
    const startCursor = page * 100 + 1;
    const limit = page === 10 ? 1 : 100;
    const rows = await client.queryOrders({
      startTime,
      endTime,
      orderStatus,
      startCursor,
      endCursor: startCursor + limit - 1
    });
    if (rows.length > limit)
      throw createApiServiceError('Shipday returned more rows than requested.');
    if (page === 10 && rows.length) return null;
    for (const raw of rows) {
      const parsed = sourceRow.safeParse(raw);
      if (
        !parsed.success ||
        parsed.data.status !== orderStatus ||
        rowsSeen.has(parsed.data.orderId)
      )
        throw createApiServiceError('Shipday returned an invalid or repeated delivery row.');
      const row = parsed.data;
      rowsSeen.add(row.orderId);
      const placed = parseUtc(row.placementTime);
      if (placed < lo || placed > hi) continue;
      const outcomeTime =
        orderStatus === 'ALREADY_DELIVERED' ? row.deliveryTime : row.failedDeliveryTime;
      // One order without an outcome time must not block the whole feed.
      if (!outcomeTime) continue;
      const occurred = parseUtc(outcomeTime);
      if (occurred <= through || occurred > until) continue;
      accepted.push({
        orderId: row.orderId,
        orderNumber: row.orderNumber,
        companyId: row.companyId,
        status: orderStatus,
        occurredAt: new Date(occurred).toISOString()
      });
    }
    if (rows.length < limit) return accepted;
  }
  return null;
};

export const deliveryEvents = triggerGroup(spec, {
  key: 'delivery_events',
  name: 'Delivery Outcomes',
  eventSchema
})
  .routingMatchers(async ctx => [{ credential: fingerprint(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const now = Date.now();
      if (ctx.input.state == null) return { events: [], updatedState: { through: now } };
      const saved = stateSchema.safeParse(ctx.input.state);
      if (!saved.success)
        throw createApiServiceError('The saved delivery checkpoint is invalid.');
      const { through, scan } = saved.data;
      const until = scan?.until ?? Math.min(now - 120_000, through + day);
      const lo = Math.max(0, through - 7 * day);
      if (
        scan &&
        (until <= through ||
          until > through + day ||
          scan.pending.at(-1)?.[1] !== until ||
          scan.pending.some(
            ([start, end], index) =>
              start < lo ||
              start > end ||
              (index > 0 && start !== (scan.pending[index - 1]?.[1] ?? -2) + 1)
          ))
      )
        throw createApiServiceError(
          'The Shipday delivery scan checkpoint has invalid bounds.'
        );
      if (until <= through) return { events: [] };
      const client = new ShipdayClient(ctx.auth);
      const events = new Map<string, Event>();
      let status = scan?.status ?? 'ALREADY_DELIVERED';
      let companyId = saved.data.companyId;
      const pending: Slice[] = scan?.pending.slice() ?? [[lo, until]];
      for (let steps = 0; steps < 2; steps++) {
        const slice = pending.shift();
        if (!slice)
          throw createApiServiceError('The Shipday delivery scan has no placement slice.');
        const emitted = await readSlice(client, status, slice, through, until);
        if (emitted === null) {
          const [start, end] = slice;
          if (start === end)
            throw createApiServiceError(
              'A one-millisecond Shipday placement slice exceeds 1000 orders for one outcome.'
            );
          const mid = start + Math.floor((end - start) / 2);
          pending.unshift([start, mid], [mid + 1, end]);
        } else {
          for (const event of emitted) events.set(key(event), event);
        }
        const [first] = events.values();
        // A replaced key from another company starts a new baseline.
        if (
          first &&
          saved.data.companyId &&
          ![...events.values()].some(event => event.companyId === saved.data.companyId)
        )
          return { events: [], updatedState: { companyId: first.companyId, through: now } };
        companyId ??= first?.companyId;
        if (pending.length === 0) {
          if (status === 'FAILED_DELIVERY')
            return {
              events: [...events].map(([idempotencyKey, payload]) => ({
                idempotencyKey,
                payload
              })),
              updatedState: { companyId, through: until }
            };
          status = 'FAILED_DELIVERY';
          pending.push([lo, until]);
        }
      }
      return {
        events: [...events].map(([idempotencyKey, payload]) => ({ idempotencyKey, payload })),
        updatedState: { companyId, through, scan: { until, status, pending } }
      };
    }
  })
  .build();

const deliveryTrigger = (
  status: z.infer<typeof terminal>,
  triggerKey: string,
  name: string,
  type: string
) =>
  SlateTrigger.create(spec, { key: triggerKey, name })
    .triggerGroup(deliveryEvents)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['orderId', 'companyId', 'status'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return event.success && event.data.status === status;
    })
    .map(async ({ input }) => ({ type, id: key(input), output: input }))
    .build();

export const orderDelivered = deliveryTrigger(
  'ALREADY_DELIVERED',
  'order_delivered',
  'Order Delivered',
  'order.delivered'
);
export const orderDeliveryFailed = deliveryTrigger(
  'FAILED_DELIVERY',
  'order_delivery_failed',
  'Order Delivery Failed',
  'order.delivery_failed'
);
