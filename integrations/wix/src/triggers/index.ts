import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { WixClient } from '../lib/client';
import { spec } from '../spec';

const id = z.string().min(1).max(128);
const ownerSchema = z.object({
  kind: z.enum(['site', 'installation']),
  id
});
const cursor = z.string().min(1).max(16_000);
const time = z.iso.datetime({ offset: true });
const status = z.enum(['APPROVED', 'CANCELED', 'PENDING', 'REJECTED']);
const order = z.object({
  id,
  createdDate: time,
  number: z.string().regex(/^\d+$/).optional(),
  status,
  paymentStatus: z.string().optional(),
  demo: z.boolean().optional(),
  imported: z.boolean().optional()
});
const event = order.extend({ owner: ownerSchema, source: z.literal('orders.search') });
const response = z.object({
  orders: z
    .array(
      order.extend({
        number: z.union([z.string().regex(/^\d+$/), z.int().nonnegative()]).optional()
      })
    )
    .max(100),
  metadata: z
    .object({
      cursors: z.object({ next: cursor.optional() }).optional(),
      hasNext: z.boolean().optional()
    })
    .optional()
});
const capacity = 128;
const maxRestarts = 3;
const stateSchema = z
  .object({
    owner: ownerSchema,
    from: z.number().int().nonnegative().max(8_640_000_000_000_000),
    inFlight: z
      .object({
        to: z.number().int().positive().max(8_640_000_000_000_000),
        cursor,
        seenCursors: z
          .array(z.string().regex(/^[a-f0-9]{64}$/))
          .min(1)
          .max(capacity),
        restarts: z.int().positive().optional()
      })
      .optional()
  })
  .refine(value => !value.inFlight || value.inFlight.to > value.from);
const settleMs = 5 * 60_000;
const windowMs = 60 * 60_000;
const iso = (ms: number) => new Date(ms).toISOString();
const cursorId = (value: string) => createHash('sha256').update(value).digest('hex');
const eventKey = (value: z.infer<typeof event>) =>
  JSON.stringify([value.owner.kind, value.owner.id, value.id]);
const ownerFor = (
  auth: { instanceId?: string; siteId?: string; accountId?: string },
  legacy: { siteId?: string; accountId?: string }
) => {
  if (auth.instanceId) return { kind: 'installation', id: auth.instanceId } as const;
  const siteId = auth.siteId ?? legacy.siteId;
  if (auth.accountId || (!auth.siteId && legacy.accountId))
    throw createApiServiceError('Wix order events require a site connection.');
  return parseWithServiceError(
    ownerSchema,
    { kind: 'site', id: siteId },
    'Wix order events require a site ID or an OAuth installation.'
  );
};

// https://dev.wix.com/docs/api-reference/business-solutions/e-commerce/orders/search-orders
export const commerceOrders = triggerGroup(spec, {
  key: 'commerce_orders',
  name: 'Commerce Orders',
  description: 'Find new orders that are visible in Wix order search.',
  eventSchema: event
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const owner = ownerFor(ctx.auth, ctx.config);
      if (ctx.input.state === null)
        return { events: [], updatedState: { owner, from: Date.now() } };
      const state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'Invalid Wix order checkpoint.'
      );
      if (state.owner.kind !== owner.kind || state.owner.id !== owner.id) {
        throw createApiServiceError(
          'The Wix order checkpoint belongs to a different site connection.'
        );
      }
      const to = state.inFlight?.to ?? Math.min(Date.now() - settleMs, state.from + windowMs);
      if (to <= state.from) return { events: [] };
      const client = new WixClient({
        token: ctx.auth.token,
        siteId: owner.kind === 'site' ? owner.id : undefined
      });
      let resumed = state.inFlight;
      let restarts = resumed?.restarts ?? 0;
      let raw: unknown;
      if (resumed) {
        try {
          raw = await client.searchOrders({ limit: 100, cursor: resumed.cursor });
        } catch (error) {
          // Wix documents no expiry error. The request carries only the cursor, so
          // a 400 means the cursor is unusable and the window is read again. The limit
          // per window surfaces a request that Wix rejects every time.
          if (getUpstreamErrorStatus(error) !== 400 || restarts >= maxRestarts) throw error;
          restarts++;
          ctx.warn('wix_order_cursor_restarted');
          resumed = undefined;
        }
      }
      raw ??= await client.searchOrders({
        limit: 100,
        filter: {
          $and: [
            { createdDate: { $gte: iso(state.from) } },
            { createdDate: { $lt: iso(to) } },
            { status: { $in: status.options } }
          ]
        },
        sort: [{ fieldName: 'createdDate', order: 'ASC' }]
      });
      const page = parseWithServiceError(response, raw, 'Invalid Wix order search results.');
      const unique = new Map<string, z.infer<typeof event>>();
      for (const order of page.orders) {
        const created = Date.parse(order.createdDate);
        if (created < state.from || created >= to) {
          throw createApiServiceError(
            'Wix returned an order outside the requested creation window.'
          );
        }
        unique.set(order.id, {
          ...order,
          number: order.number === undefined ? undefined : String(order.number),
          owner,
          source: 'orders.search'
        });
      }
      const next = page.metadata?.cursors?.next;
      if (page.metadata?.hasNext && !next) {
        throw createApiServiceError(
          'Wix indicated that more orders exist without returning a cursor.'
        );
      }
      const events = [...unique.values()].map(payload => ({
        payload,
        idempotencyKey: eventKey(payload)
      }));
      if (!next) return { events, updatedState: { owner, from: to } };
      const seenCursors = resumed?.seenCursors ?? [];
      const fingerprint = cursorId(next);
      if (seenCursors.includes(fingerprint)) {
        throw createApiServiceError('Wix order pagination repeated a cursor.');
      }
      return {
        events,
        updatedState: {
          owner,
          from: state.from,
          inFlight: {
            to,
            cursor: next,
            seenCursors: [...seenCursors, fingerprint].slice(-capacity),
            ...(restarts ? { restarts } : {})
          }
        }
      };
    }
  })
  .routingMatchers(async ctx => [ownerFor(ctx.auth, ctx.config)])
  .build();

export const orderCreated = SlateTrigger.create(spec, {
  key: 'order_created',
  name: 'Order Created',
  description: 'A new order record becomes available to order search.'
})
  .triggerGroup(commerceOrders)
  .input(event)
  .output(order.omit({ id: true }).extend({ orderId: id }))
  .eventAttributes(['orderId', 'status', 'paymentStatus'])
  .matches(payload => event.safeParse(payload).success)
  .map(async ctx => {
    const {
      id: orderId,
      createdDate,
      number,
      status,
      paymentStatus,
      demo,
      imported
    } = ctx.input;
    return {
      type: 'order.created',
      id: eventKey(ctx.input),
      output: { orderId, createdDate, number, status, paymentStatus, demo, imported }
    };
  })
  .build();
