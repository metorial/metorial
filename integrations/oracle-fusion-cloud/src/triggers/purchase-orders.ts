import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import type { OracleFusionAuthOutput } from '../auth';
import { OracleFusionClient } from '../lib/client';
import { getOracleIdentityProfile } from '../lib/identity';
import { spec } from '../spec';

const datetime = z.iso.datetime({ offset: true });
const purchaseOrderId = z.number().int().positive();
const positionSchema = z.object({ CreationDate: datetime, POHeaderId: purchaseOrderId });
const millis = z.number().int().min(0).max(8_640_000_000_000_000);
const checkpointSchema = z.object({
  connection: z.string().regex(/^[a-f0-9]{64}$/),
  since: millis,
  window: z.object({ until: millis, after: positionSchema }).nullable()
});
const outputSchema = z.object({ purchaseOrderId, createdAt: datetime });
const eventSchema = outputSchema.extend({ type: z.literal('purchase_order.created') });
type Position = z.infer<typeof positionSchema>;

const identity = async (auth: OracleFusionAuthOutput) => {
  const profile = await getOracleIdentityProfile(auth);
  return createHash('sha256')
    .update(JSON.stringify([profile.instanceUrl, profile.id, auth.resourceScope]))
    .digest('hex');
};

// Date.parse truncates sub-millisecond digits; preserve them to check the provider's page order.
const precision = (value: string) =>
  (/\.(\d+)/.exec(value)?.[1] ?? '').padEnd(3, '0').slice(3);
const compare = (left: Position, right: Position) => {
  const time = Date.parse(left.CreationDate) - Date.parse(right.CreationDate);
  if (time) return time;
  const a = precision(left.CreationDate);
  const b = precision(right.CreationDate);
  const digits = Math.max(a.length, b.length);
  const x = a.padEnd(digits, '0');
  const y = b.padEnd(digits, '0');
  return (x < y ? -1 : x > y ? 1 : 0) || left.POHeaderId - right.POHeaderId;
};

export const purchaseOrderEvents = triggerGroup(spec, {
  key: 'purchase_order_events',
  name: 'Purchase Order Events',
  description: 'Check Oracle Fusion Procurement for newly created purchase orders.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const connection = await identity(ctx.auth);
      const now = Date.now();
      const state =
        ctx.input.state === null
          ? { connection, since: now, window: null }
          : parseWithServiceError(
              checkpointSchema,
              ctx.input.state,
              'Invalid saved purchase order checkpoint.'
            );
      if (state.connection !== connection || ctx.input.state === null) {
        return { events: [], updatedState: { connection, since: now, window: null } };
      }

      // Rows committed late keep their earlier CreationDate, so stay behind the present.
      const until = state.window?.until ?? now - 5 * 60_000;
      if (until <= state.since) return { events: [] };
      if (until > now) throw createApiServiceError('Invalid purchase order polling window.');
      const client = new OracleFusionClient(ctx.auth);
      let after = state.window?.after;
      let hasMore = false;
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];

      // CreationDate and POHeaderId are queryable. Keyset paging avoids skipping rows when
      // records disappear ahead of an offset; POHeaderId orders timestamp ties.
      // https://docs.oracle.com/en/cloud/saas/procurement/26c/fapra/op-purchaseorders-get.html
      const windowQuery = `CreationDate >= '${new Date(state.since).toISOString()}' and CreationDate < '${new Date(until).toISOString()}'`;
      for (let pageNumber = 0; pageNumber < 2; pageNumber++) {
        const q = after
          ? `${windowQuery} and (CreationDate > '${after.CreationDate}' or (CreationDate = '${after.CreationDate}' and POHeaderId > ${after.POHeaderId}))`
          : windowQuery;
        const page = await client.list('fscm', '/purchaseOrders', {
          fields: 'POHeaderId,CreationDate',
          orderBy: 'CreationDate:asc,POHeaderId:asc',
          limit: 100,
          q
        });
        hasMore = page.hasMore;
        if (hasMore && page.items.length === 0)
          throw createApiServiceError(
            'Oracle Fusion returned an empty partial purchase order page.'
          );
        for (const raw of page.items) {
          const row = parseWithServiceError(
            positionSchema,
            raw,
            'Oracle Fusion returned an invalid purchase order.'
          );
          const at = Date.parse(row.CreationDate);
          if (at < state.since || at >= until || (after && compare(row, after) <= 0))
            throw createApiServiceError(
              'Oracle Fusion returned purchase orders outside the requested order or window.'
            );
          after = row;
          events.push({
            payload: {
              type: 'purchase_order.created',
              purchaseOrderId: row.POHeaderId,
              createdAt: row.CreationDate
            },
            idempotencyKey: `${connection}/${row.POHeaderId}`
          });
        }
        if (!hasMore) break;
      }

      return {
        events,
        updatedState:
          hasMore && after
            ? { ...state, window: { until, after } }
            : { connection, since: until, window: null }
      };
    }
  })
  .routingMatchers(async ctx => [{ connection: await identity(ctx.auth) }])
  .build();

export const purchaseOrderCreated = SlateTrigger.create(spec, {
  key: 'purchase_order_created',
  name: 'Purchase Order Created',
  description: 'Fires for a newly created purchase order visible to the connected Oracle user.'
})
  .triggerGroup(purchaseOrderEvents)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['purchaseOrderId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { type, ...output } }) => ({
    type,
    id: String(output.purchaseOrderId),
    output
  }))
  .build();
