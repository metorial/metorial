import {
  createApiServiceError,
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { CultsClient } from '../lib/client';
import { spec } from '../spec';

let pageSize = 100;
let historyLimit = 2000;
let overlapMs = 60 * 60 * 1000;
let timestamp = z.iso.datetime({ offset: true });
let dateField = timestamp.nullish();
let resourceId = z.string().min(1);
let text = z.string().nullish();
let creation = z.object({ identifier: resourceId, name: text, url: text });
let activity = z.object({
  type: z.enum(['sale.created', 'sale.paid_out', 'design.published']),
  resourceId,
  occurredAt: timestamp,
  creationId: text,
  creationName: text,
  creationUrl: text,
  amount: z.number().nullish(),
  currency: text
});
type Activity = z.infer<typeof activity>;
let checkpoint = z.object({
  username: z.string().min(1),
  source: z.string(),
  activatedAt: z.number().int().nonnegative(),
  checkedAt: z.number().int().nonnegative(),
  seen: z.array(seenEntrySchema).max(historyLimit * 2)
});
let eventId = (row: Activity) => `${row.type}:${row.resourceId}`;

let readHistory = async <T extends { id: string }>(
  client: CultsClient,
  query: string,
  schema: z.ZodType<T>
) => {
  let batchSchema = z.object({
    myself: z.object({
      batch: z.object({ total: z.number().int().nonnegative(), results: z.array(schema) })
    })
  });
  let total: number | undefined;
  let rows = new Map<string, T>();
  let offset = 0;
  while (total === undefined || offset < total) {
    let { batch } = parseWithServiceError(
      batchSchema,
      await client.query<unknown>(query, { limit: pageSize, offset }),
      'Cults returned an invalid activity history.'
    ).myself;
    total ??= batch.total;
    if (batch.total !== total || batch.results.length !== Math.min(pageSize, total - offset)) {
      throw createApiServiceError(
        'The Cults activity history changed while it was being read. Try again.'
      );
    }
    for (let row of batch.results) {
      if (rows.has(row.id)) {
        throw createApiServiceError(
          'Cults returned duplicate records while paging the activity history.'
        );
      }
      rows.set(row.id, row);
    }
    offset += batch.results.length;
    // The sort order is undocumented, so a long history is read from both ends.
    if (total > historyLimit && offset === historyLimit / 2) offset = total - offset;
  }
  return { rows: rows.values(), truncated: total > historyLimit };
};

let saleSchema = z.object({
  id: resourceId,
  createdAt: dateField,
  payedOutAt: dateField,
  income: z.object({ value: z.number().nullish() }).nullish(),
  creation: creation.nullish()
});
let designSchema = z.object({ id: resourceId, name: text, url: text, publishedAt: dateField });

let saleQuery = `
  query WatchSales($limit: Int, $offset: Int) {
    myself { batch: salesBatch(limit: $limit, offset: $offset) { total results {
      id createdAt payedOutAt income(currency: USD) { value }
      creation { identifier name(locale: EN) url(locale: EN) }
    } } }
  }
`;
let designQuery = `
  query WatchDesigns($limit: Int, $offset: Int) {
    myself { batch: creationsBatch(limit: $limit, offset: $offset) { total results {
      id: identifier name(locale: EN) url(locale: EN) publishedAt
    } } }
  }
`;

let makeGroup = <T extends { id: string }>(
  key: string,
  name: string,
  query: string,
  schema: z.ZodType<T>,
  toEvents: (row: T) => Activity[]
) =>
  triggerGroup(spec, { key, name, eventSchema: activity })
    .polling({
      intervalSeconds: 3600,
      pollEvents: async ctx => {
        let username = ctx.auth.username.trim();
        let now = Date.now();
        let state =
          ctx.input.state == null
            ? { source: key, username, activatedAt: now, checkedAt: now, seen: [] }
            : parseWithServiceError(
                checkpoint,
                ctx.input.state,
                'The saved Cults activity checkpoint is invalid.'
              );
        if (
          state.username !== username ||
          state.source !== key ||
          state.activatedAt > state.checkedAt
        ) {
          throw createApiServiceError(
            'The saved Cults activity checkpoint does not match this account and source.'
          );
        }
        if (now < state.checkedAt) return { events: [] };
        let { rows, truncated } = await readHistory(new CultsClient(ctx.auth), query, schema);
        if (truncated) {
          ctx.warn({
            message:
              'Cults history is large; only its first and last 1,000 records are checked.',
            source: key
          });
        }
        let floor = Math.max(state.activatedAt, state.checkedAt - overlapMs);
        let seen = new Map(state.seen.map(entry => [entry.key, entry]));
        let events: { payload: Activity; idempotencyKey: string }[] = [];
        for (let row of rows) {
          for (let payload of toEvents(row)) {
            let at = Date.parse(payload.occurredAt);
            let idempotencyKey = eventId(payload);
            let entry = seenEntryKey(idempotencyKey);
            if (at <= floor || at > now || seen.has(entry)) continue;
            events.push({ payload, idempotencyKey });
            seen.set(entry, { key: entry, at });
          }
        }
        return {
          events,
          updatedState: {
            ...state,
            checkedAt: now,
            seen: pruneSeenEntries(seen.values(), {
              cutoff: now - overlapMs,
              maxEntries: historyLimit * 2
            })
          }
        };
      }
    })
    .routingMatchers(async ({ auth }) => [{ username: auth.username.trim() }])
    .build();

export let sales = makeGroup('sales', 'Cults Sales', saleQuery, saleSchema, sale => {
  let details = {
    resourceId: sale.id,
    creationId: sale.creation?.identifier ?? null,
    creationName: sale.creation?.name ?? null,
    creationUrl: sale.creation?.url ?? null,
    amount: sale.income?.value ?? null,
    currency: 'USD'
  };
  let events: Activity[] = [];
  if (sale.createdAt)
    events.push({ ...details, type: 'sale.created', occurredAt: sale.createdAt });
  if (sale.payedOutAt)
    events.push({ ...details, type: 'sale.paid_out', occurredAt: sale.payedOutAt });
  return events;
});

export let designs = makeGroup(
  'designs',
  'Cults Designs',
  designQuery,
  designSchema,
  design =>
    design.publishedAt
      ? [
          {
            type: 'design.published',
            resourceId: design.id,
            occurredAt: design.publishedAt,
            creationId: design.id,
            creationName: design.name ?? null,
            creationUrl: design.url ?? null
          }
        ]
      : []
);

export let activityTriggers = (
  [
    [sales, 'sale.created', 'sale_created', 'Sale Recorded'],
    [sales, 'sale.paid_out', 'sale_paid_out', 'Sale Paid Out'],
    [designs, 'design.published', 'design_published', 'Design Published']
  ] as const
).map(([group, type, key, name]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(group)
    .input(activity)
    .output(activity)
    .eventAttributes(['resourceId', 'creationId', 'currency'])
    .matches(payload => {
      let parsed = activity.safeParse(payload);
      return parsed.success && parsed.data.type === type;
    })
    .map(async ({ input }) => ({ type, id: eventId(input), output: input }))
    .build()
);
