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
import { FirmaoClient } from '../lib/client';
import { spec } from '../spec';

const resource = z.enum(['customers', 'tasks']);
const changeType = z.enum(['created', 'updated']);
const sources = resource.options.flatMap(resourceName =>
  changeType.options.map(change => ({ resourceName, change }))
);
const timestamp = z.string().datetime({ offset: true });
const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const eventSchema = z.object({
  organizationId: z.string().min(1),
  resource,
  change: changeType,
  recordId: id,
  name: z.string().nullish(),
  createdAt: timestamp,
  updatedAt: timestamp
});
const row = z.object({
  id,
  name: z.string().nullish(),
  creationDate: timestamp,
  lastUpdateDate: timestamp
});
const response = z.object({
  data: z.array(row),
  totalSize: z.number().int().min(-1)
});
const time = z.number().int().nonnegative().max(253_402_300_799_000);
const checkpoint = z
  .object({
    organizationId: z.string().min(1),
    started: time,
    through: time,
    seen: z.array(seenEntrySchema).max(4000),
    scan: z
      .object({
        until: time,
        sourceIndex: z
          .number()
          .int()
          .min(0)
          .max(sources.length - 1),
        after: id.optional()
      })
      .optional()
  })
  .refine(
    value =>
      value.started <= value.through && (!value.scan || value.scan.until > value.through)
  );
const keyOf = (event: z.infer<typeof eventSchema>) =>
  JSON.stringify([
    event.organizationId,
    event.resource,
    event.recordId,
    event.change,
    event.change === 'created' ? event.createdAt : event.updatedAt
  ]);
const overlap = 15 * 60_000;
const pageSize = 50;
const pageBudget = 20;
const catchupWindow = 60 * 60_000;

// https://firmao.pl/wp-content/uploads/2026/05/API-Documentation_EN.pdf §4(b), §4(d)
export const recordChanges = triggerGroup(spec, {
  key: 'record_changes',
  name: 'Customer and Task Changes',
  description: 'Watch customers and tasks created or updated in Firmao.',
  eventSchema
})
  .routingMatchers(async ctx =>
    ctx.auth?.token && ctx.config?.organizationId
      ? [{ organizationId: ctx.config.organizationId }]
      : []
  )
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const organizationId = ctx.config?.organizationId;
      if (!organizationId || !ctx.auth?.token)
        throw createApiServiceError('Connect Firmao API credentials for your organization.');
      const client = new FirmaoClient({ token: ctx.auth.token, organizationId });
      const now = Math.floor(Date.now() / 1000) * 1000;
      if (ctx.input.state == null) {
        return {
          events: [],
          updatedState: { organizationId, started: now, through: now, seen: [] }
        };
      }
      const state = parseWithServiceError(
        checkpoint,
        ctx.input.state,
        'Invalid Firmao polling checkpoint.'
      );
      if (state.organizationId !== organizationId)
        throw createApiServiceError(
          'The Firmao polling checkpoint belongs to a different organization.'
        );
      const until = state.scan?.until ?? Math.min(now - 60_000, state.through + catchupWindow);
      if (until <= state.through) return { events: [] };
      const since = Math.max(state.started, state.through - overlap);
      const seen = new Map(state.seen.map(entry => [entry.key, entry]));
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      const emit = (payload: z.infer<typeof eventSchema>, at: number) => {
        const idempotencyKey = keyOf(payload);
        const key = seenEntryKey(idempotencyKey);
        if (seen.has(key)) return;
        seen.set(key, { key, at });
        events.push({ payload, idempotencyKey });
      };
      let sourceIndex = state.scan?.sourceIndex ?? 0;
      let after = state.scan?.after;
      for (let page = 0; page < pageBudget; page++) {
        const source = sources[sourceIndex];
        if (!source) break;
        const { resourceName, change } = source;
        const field = change === 'created' ? 'creationDate' : 'lastUpdateDate';
        const result = parseWithServiceError(
          response,
          await client.list(resourceName, {
            start: 0,
            limit: pageSize,
            sort: 'id',
            dir: 'ASC',
            filters: {
              [`${field}(ge)`]: new Date(since).toISOString(),
              [`${field}(lt)`]: new Date(until).toISOString(),
              ...(after !== undefined && { 'id(gt)': String(after) })
            }
          }),
          'Firmao returned an invalid change page.'
        );
        if (
          result.data.length > pageSize ||
          (result.totalSize !== -1 && result.totalSize < result.data.length) ||
          (!result.data.length && result.totalSize !== 0)
        )
          throw createApiServiceError('Firmao returned an incomplete change page.');
        for (const record of result.data) {
          const created = Date.parse(record.creationDate);
          const updated = Date.parse(record.lastUpdateDate);
          const at = change === 'created' ? created : updated;
          if (
            !Number.isFinite(created) ||
            !Number.isFinite(updated) ||
            at < since ||
            at >= until ||
            (after !== undefined && record.id <= after)
          )
            throw createApiServiceError(
              'Firmao did not honor the change window or pagination filters.'
            );
          after = record.id;
          if (change === 'updated' && updated <= created) continue;
          emit(
            {
              change,
              organizationId,
              resource: resourceName,
              recordId: record.id,
              name: record.name,
              createdAt: new Date(created).toISOString(),
              updatedAt: new Date(updated).toISOString()
            },
            at
          );
        }
        if (result.totalSize === result.data.length) {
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
          through,
          scan: complete ? undefined : { until, sourceIndex, after },
          seen: pruneSeenEntries(seen.values(), {
            cutoff: through - overlap,
            maxEntries: 4000,
            onOverflow: dropped => ctx.warn(`firmao_change_dedup_limit: ${dropped}`)
          })
        }
      };
    }
  })
  .build();

export const recordTriggers = resource.options.flatMap(resourceName =>
  (['created', 'updated'] as const).map(change => {
    const schema = eventSchema.extend({
      resource: z.literal(resourceName),
      change: z.literal(change)
    });
    const label = resourceName === 'customers' ? 'Customer' : 'Task';
    const subject = label.toLowerCase();
    return SlateTrigger.create(spec, {
      key: `${subject}_${change}`,
      name: `${label} ${change === 'created' ? 'Created' : 'Updated'}`
    })
      .triggerGroup(recordChanges)
      .input(schema)
      .output(schema)
      .matches(payload => schema.safeParse(payload).success)
      .eventAttributes(['organizationId', 'recordId'])
      .map(async ctx => ({
        type: `${subject}.${change}`,
        id: keyOf(ctx.input),
        output: ctx.input
      }))
      .build();
  })
);
