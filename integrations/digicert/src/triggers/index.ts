import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { spec } from '../spec';

const platformSchema = z.enum(['certcentral', 'certcentral_eu']);
const origins = {
  certcentral: 'https://www.digicert.com',
  certcentral_eu: 'https://certcentral.digicert.eu'
} as const;
const limit = 1000;
const requestsPerPoll = 5;
const maximumSliceSeconds = 86_400;
const settlementSeconds = 120;
const mdtOffsetSeconds = 6 * 3600;
const status = z.enum([
  'pending',
  'reissue_pending',
  'rejected',
  'processing',
  'issued',
  'revoked',
  'canceled',
  'needs_approval',
  'expired',
  'waiting_pickup'
]);
const orderId = z.number().int().positive();
const outputSchema = z.object({ orderId, status });
const eventSchema = outputSchema.extend({ since: z.number().int().nonnegative() });
const stateSchema = z.object({
  platform: platformSchema,
  nextSecond: z.number().int().nonnegative().max(253_402_300_799),
  sliceSeconds: z.number().int().positive().max(maximumSliceSeconds)
});
const ordersSchema = z.object({
  orders: z.array(z.object({ order_id: orderId, status: z.string().min(1) })),
  errors: z.never().optional(),
  page: z.object({ total: z.number().int().nonnegative() }).optional()
});
const sourceSchema = z.union([
  ordersSchema,
  z.strictObject({}).transform((): z.infer<typeof ordersSchema> => ({ orders: [] }))
]);

// CertCentral documents MDT (UTC-06:00) and uses four-digit years in its query examples.
// URLSearchParams serializes the space as the documented "+" date/time separator.
const formatMdt = (epochSecond: number) =>
  new Date((epochSecond - mdtOffsetSeconds) * 1000)
    .toISOString()
    .slice(0, 19)
    .replace('T', ' ');

async function fetchOrderStatusChanges(
  token: string,
  platform: z.infer<typeof platformSchema>,
  firstSecond: number,
  lastSecond: number
): Promise<unknown> {
  const url = new URL('/services/v2/order/certificate/status-changes', origins[platform]);
  url.search = new URLSearchParams({
    'filters[status_last_updated]': `${formatMdt(firstSecond)}...${formatMdt(lastSecond)}`,
    limit: String(limit)
  }).toString();
  const failure = (upstreamStatus?: number) =>
    createApiServiceError('Unable to read CertCentral order status changes.', {
      reason: 'digicert_order_status_request_failed',
      upstreamStatus
    });
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { Accept: 'application/json', 'X-DC-DEVKEY': token },
      redirect: 'error',
      signal: AbortSignal.timeout(10_000)
    });
  } catch {
    throw failure();
  }
  if (!response.ok) throw failure(response.status);
  return response.json().catch(() => {
    throw failure(response.status);
  });
}

const eventId = (event: z.infer<typeof eventSchema>) =>
  `${event.orderId}:${event.status}:${event.since}`;

export const orderStatusEvents = triggerGroup(spec, {
  key: 'order_status',
  name: 'Certificate Order Status',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { platform } = ctx.config;
      const currentSecond = Math.floor(Date.now() / 1000);
      const previous =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid CertCentral polling state.'
            );
      if (!previous || previous.platform !== platform) {
        return {
          events: [],
          updatedState: {
            platform,
            nextSecond: currentSecond + 1,
            sliceSeconds: maximumSliceSeconds
          }
        };
      }
      const horizon = currentSecond - settlementSeconds;
      let { nextSecond, sliceSeconds } = previous;
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      for (let attempt = 0; attempt < requestsPerPoll && nextSecond <= horizon; attempt++) {
        const lastSecond = Math.min(horizon, nextSecond + sliceSeconds - 1);
        const { orders, page } = parseWithServiceError(
          sourceSchema,
          await fetchOrderStatusChanges(ctx.auth.token, platform, nextSecond, lastSecond),
          'CertCentral returned an invalid order status response.',
          { reason: 'digicert_order_status_response_invalid' }
        );
        if (orders.length >= limit || (page?.total ?? 0) > orders.length) {
          const width = lastSecond - nextSecond + 1;
          if (width === 1) {
            // Commit any complete earlier slices before surfacing this blocked second.
            if (nextSecond !== previous.nextSecond) {
              return { events, updatedState: { platform, nextSecond, sliceSeconds: 1 } };
            }
            throw createApiServiceError(
              'CertCentral returned an incomplete result for a single second. Polling stopped at that second.',
              { reason: 'digicert_order_status_second_incomplete' }
            );
          }
          sliceSeconds = Math.floor(width / 2);
          continue;
        }
        // Defer this complete slice if its rows might exceed the dispatch budget.
        // The next poll starts at the same second and reads it again.
        if (events.length + orders.length > limit) break;
        const seen = new Set<string>();
        for (const order of orders) {
          const parsed = status.safeParse(order.status);
          if (!parsed.success) continue;
          const payload = { orderId: order.order_id, status: parsed.data, since: nextSecond };
          const idempotencyKey = eventId(payload);
          if (seen.has(idempotencyKey)) continue;
          seen.add(idempotencyKey);
          events.push({ payload, idempotencyKey });
        }
        nextSecond = lastSecond + 1;
        // Stay at the current resolution on a dense slice; grow when there is headroom.
        if (orders.length < limit / 2) {
          sliceSeconds = Math.min(maximumSliceSeconds, sliceSeconds * 2);
        }
      }
      return { events, updatedState: { platform, nextSecond, sliceSeconds } };
    }
  })
  .routingMatchers(async ctx => [{ platform: ctx.config.platform }])
  .build();

export const orderStatusChanged = SlateTrigger.create(spec, {
  key: 'order_status_changed',
  name: 'Certificate Order Status Changed',
  description:
    'Detect the latest known status of an order changed in your CertCentral account.'
})
  .triggerGroup(orderStatusEvents)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['orderId', 'status'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    id: eventId(input),
    type: 'order.status_changed',
    output: { orderId: input.orderId, status: input.status }
  }))
  .build();
