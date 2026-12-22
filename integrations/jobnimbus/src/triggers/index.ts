import { createHash } from 'node:crypto';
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
import { Client } from '../lib/client';
import { spec } from '../spec';

const kind = z.enum(['contact', 'job']);
const changeType = z.enum(['created', 'updated']);
const text = z.string().min(1);
const seconds = z.number().int().nonnegative().max(253_402_300_799);
const recordNumber = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const sources = kind.options.flatMap(recordType =>
  changeType.options.map(change => ({ recordType, change }))
);
const eventSchema = z.object({
  recordType: kind,
  recordId: text,
  accountId: text,
  change: changeType,
  createdAt: seconds,
  updatedAt: seconds,
  name: z.string().optional(),
  status: z.string().optional()
});
const rowSchema = z.object({
  type: kind,
  recid: recordNumber,
  jnid: text,
  customer: text,
  date_created: seconds,
  date_updated: seconds,
  display_name: z.string().nullish(),
  name: z.string().nullish(),
  status_name: z.string().nullish()
});
const pageSchema = z.object({
  count: z.number().int().nonnegative(),
  results: z.array(rowSchema)
});
const checkpoint = z
  .object({
    customer: text.optional(),
    started: seconds,
    through: seconds,
    seen: z.array(seenEntrySchema).max(8000),
    scan: z
      .object({
        until: seconds,
        sourceIndex: z
          .number()
          .int()
          .min(0)
          .max(sources.length - 1),
        after: recordNumber.optional()
      })
      .optional()
  })
  .refine(
    value =>
      value.started <= value.through && (!value.scan || value.scan.until > value.through)
  );
const fingerprint = (token: string) => createHash('sha256').update(token).digest('hex');
const keyOf = (event: z.infer<typeof eventSchema>) =>
  `${event.accountId}:${event.recordType}:${event.recordId}:${event.change}:${
    event.change === 'created' ? event.createdAt : event.updatedAt
  }`;
const pageSize = 200;
const pageBudget = 20;
const overlap = 15 * 60;
const indexingDelay = 2 * 60;
const catchupWindow = 60 * 60;

// https://developer.jobnimbus.com/v0-legacy/docs/jobnimbus-legacy-apis
export const recordChanges = triggerGroup(spec, {
  key: 'record_changes',
  name: 'Contact and Job Changes',
  description: 'Watch records created or updated in JobNimbus.',
  eventSchema
})
  .routingMatchers(async ctx =>
    ctx.auth?.token ? [{ credential: fingerprint(ctx.auth.token) }] : []
  )
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      if (!ctx.auth?.token) throw createApiServiceError('Connect a JobNimbus API key.');
      const now = Math.floor(Date.now() / 1000);
      if (ctx.input.state == null) {
        return {
          events: [],
          updatedState: { started: now, through: now, seen: [] }
        };
      }
      const state = parseWithServiceError(
        checkpoint,
        ctx.input.state,
        'Invalid JobNimbus polling checkpoint.'
      );
      const until =
        state.scan?.until ?? Math.min(now - indexingDelay, state.through + catchupWindow);
      if (until <= state.through) return { events: [] };
      const since = Math.max(state.started, state.through - overlap);
      const client = new Client(ctx.auth);
      const seen = new Map(state.seen.map(entry => [entry.key, entry]));
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      const emit = (payload: z.infer<typeof eventSchema>, at: number) => {
        const idempotencyKey = keyOf(payload);
        const key = seenEntryKey(idempotencyKey);
        if (seen.has(key)) return;
        seen.set(key, { key, at: at * 1000 });
        events.push({ payload, idempotencyKey });
      };
      let customer: string | undefined;
      let sourceIndex = state.scan?.sourceIndex ?? 0;
      let after = state.scan?.after;
      for (let page = 0; page < pageBudget; page++) {
        const source = sources[sourceIndex];
        if (!source) break;
        const { recordType, change } = source;
        const field = change === 'created' ? 'date_created' : 'date_updated';
        const query = {
          from: 0,
          size: pageSize,
          sortField: 'recid',
          sortDirection: 'asc' as const,
          filter: {
            must: [
              { range: { [field]: { gte: since, lte: until - 1 } } },
              ...(after === undefined ? [] : [{ range: { recid: { gt: after } } }])
            ]
          }
        };
        const result = parseWithServiceError(
          pageSchema,
          await (recordType === 'contact'
            ? client.listContacts(query)
            : client.listJobs(query)),
          'JobNimbus returned an invalid change page.'
        );
        if (
          result.results.length > pageSize ||
          result.results.length > result.count ||
          (!result.results.length && result.count !== 0)
        )
          throw createApiServiceError('JobNimbus returned an incomplete change page.');
        for (const row of result.results) {
          const at = row[field];
          if (
            row.type !== recordType ||
            at < since ||
            at >= until ||
            (after !== undefined && row.recid <= after)
          )
            throw createApiServiceError(
              'JobNimbus returned out-of-window or unsorted records.'
            );
          after = row.recid;
          if (!customer) {
            customer = row.customer;
            // A replaced key from another account starts a new baseline.
            if (state.customer && customer !== state.customer)
              return {
                events: [],
                updatedState: { customer, started: now, through: now, seen: [] }
              };
          }
          if (change === 'updated' && row.date_updated <= row.date_created) continue;
          emit(
            {
              change,
              recordType,
              recordId: row.jnid,
              accountId: row.customer,
              createdAt: row.date_created,
              updatedAt: row.date_updated,
              name: row.display_name ?? row.name ?? undefined,
              status: row.status_name ?? undefined
            },
            at
          );
        }
        if (result.results.length === result.count) {
          sourceIndex++;
          after = undefined;
        }
      }
      const complete = sourceIndex === sources.length;
      const through = complete ? until : state.through;
      return {
        events,
        updatedState: {
          ...state,
          customer: state.customer ?? customer,
          through,
          scan: complete ? undefined : { until, sourceIndex, after },
          seen: pruneSeenEntries(seen.values(), {
            cutoff: (through - overlap) * 1000,
            maxEntries: 8000,
            onOverflow: dropped => ctx.warn(`jobnimbus_change_dedup_limit: ${dropped}`)
          })
        }
      };
    }
  })
  .build();

export const recordTriggers = kind.options.flatMap(recordType =>
  (['created', 'updated'] as const).map(change => {
    const schema = eventSchema.extend({
      recordType: z.literal(recordType),
      change: z.literal(change)
    });
    const label = recordType === 'contact' ? 'Contact' : 'Job';
    return SlateTrigger.create(spec, {
      key: `${recordType}_${change}`,
      name: `${label} ${change === 'created' ? 'Created' : 'Updated'}`
    })
      .triggerGroup(recordChanges)
      .input(schema)
      .output(schema)
      .matches(payload => schema.safeParse(payload).success)
      .eventAttributes(['accountId', 'recordId', 'status'])
      .map(async ctx => ({
        type: `${recordType}.${change}`,
        id: keyOf(ctx.input),
        output: ctx.input
      }))
      .build();
  })
);
