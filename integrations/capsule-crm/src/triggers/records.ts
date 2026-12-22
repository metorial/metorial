import {
  createApiServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { CapsuleClient } from '../lib/client';
import { spec } from '../spec';

const pageSize = 100;
const queryBudget = 8;
const day = 86_400_000;
const overlap = 30 * 60_000;
const maxSeen = 1600;
const time = z
  .number()
  .int()
  .min(0)
  .max(Date.UTC(9999, 0, 1));
const stamp = z.string().datetime({ offset: true });
const subdomain = z.string().regex(/^[a-z0-9][a-z0-9-]*$/i);
const resources = ['parties', 'opportunities'] as const;
const maxId = Number.MAX_SAFE_INTEGER;
const rangeSchema = z
  .object({
    resource: z.enum(resources),
    minId: z.number().int().positive(),
    maxId: z.number().int().positive()
  })
  .refine(value => value.minId <= value.maxId);
const boundsFrom = (state: { startedAt: number; through: number }) =>
  Math.max(state.startedAt, state.through - overlap);
const asDay = (at: number) => new Date(at).toISOString().slice(0, 10);
const record = z
  .object({
    id: z.number().int().positive(),
    createdAt: stamp,
    updatedAt: stamp
  })
  .passthrough();
const eventSchema = z.object({
  resource: z.enum(resources),
  record
});
const outputSchema = z.object({
  recordId: record.shape.id,
  change: z.enum(['created', 'updated']),
  createdAt: stamp,
  updatedAt: stamp,
  record
});
const stateSchema = z
  .object({
    site: subdomain,
    startedAt: time,
    through: time,
    seen: z.array(seenEntrySchema).max(maxSeen),
    scan: z.object({ through: time, ranges: z.array(rangeSchema).min(1).max(56) }).optional()
  })
  .refine(
    value =>
      value.startedAt <= value.through &&
      (!value.scan ||
        (value.scan.through > value.through && value.scan.through - value.through <= day))
  );
const recordsSchema = z.array(record).max(pageSize);
const eventId = (event: z.infer<typeof eventSchema>) =>
  `${event.resource}:${event.record.id}:${Date.parse(event.record.updatedAt)}`;

async function getSite(client: CapsuleClient) {
  const parsed = z.object({ subdomain }).safeParse(await client.getSite());
  if (!parsed.success) throw createApiServiceError('Capsule CRM returned an invalid site.');
  return parsed.data.subdomain.toLowerCase();
}

export const capsuleRecords = triggerGroup(spec, {
  key: 'record_changes',
  name: 'Record Changes',
  description: 'Watch saved changes to people, organisations, and opportunities.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      const client = new CapsuleClient(ctx.auth);
      const site = await getSite(client);
      const now = Date.now();
      if (ctx.input.state === null)
        return { events: [], updatedState: { site, startedAt: now, through: now, seen: [] } };

      const saved = stateSchema.safeParse(ctx.input.state);
      if (!saved.success || saved.data.site !== site)
        throw createApiServiceError(
          'The record checkpoint does not match this Capsule CRM site.'
        );
      const { scan, ...checkpoint } = saved.data;
      const through = scan?.through ?? Math.min(now - 60_000, checkpoint.through + day);
      if (through <= saved.data.through) return { events: [] };
      const from = boundsFrom(checkpoint);
      // Capsule filters on calendar dates, not the exact UTC version timestamp.
      // Widen both sides across account timezones, then use precise timestamps here.
      const afterDay = asDay(Math.max(0, from - 2 * day));
      const beforeDay = asDay(through + 2 * day);
      const ranges =
        scan?.ranges ?? resources.map(resource => ({ resource, minId: 1, maxId }));
      const seen = new Map(saved.data.seen.map(entry => [entry.key, entry]));
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];

      for (let query = 0; query < queryBudget; query++) {
        const range = ranges.shift();
        if (!range) break;
        const { resource, minId, maxId } = range;
        const result = await client.listChangedRecordsRange(resource, {
          afterDay,
          beforeDay,
          minId,
          maxId,
          perPage: pageSize
        });
        const parsed = recordsSchema.safeParse(result.records);
        if (!parsed.success)
          throw createApiServiceError('Capsule CRM returned an invalid change range.');
        const ids = new Set<number>();
        for (const row of parsed.data) {
          if (row.id < minId || row.id > maxId || ids.has(row.id))
            throw createApiServiceError(
              'Capsule CRM returned a duplicate or out-of-range record. The scan was not advanced.'
            );
          ids.add(row.id);
        }
        if (result.hasNext || parsed.data.length === pageSize) {
          if (!ids.size || minId === maxId)
            throw createApiServiceError(
              'Capsule CRM returned inconsistent pagination. The scan was not advanced.'
            );
          // Do not continue a mutable offset or emit an incomplete range. Slice
          // the immutable ID space and independently re-read both halves.
          const split = Math.min(minId + Math.floor((maxId - minId) / 2), Math.max(...ids));
          ranges.unshift({ ...range, maxId: split }, { ...range, minId: split + 1 });
          continue;
        }
        for (const row of parsed.data) {
          const at = Date.parse(row.updatedAt);
          if (!Number.isFinite(at))
            throw createApiServiceError('Capsule CRM returned an invalid record update time.');
          if (at < from || at >= through) continue;
          const payload = { resource, record: row };
          const idempotencyKey = eventId(payload);
          const key = seenEntryKey(idempotencyKey);
          if (seen.has(key)) continue;
          seen.set(key, { key, at });
          events.push({ payload, idempotencyKey });
        }
      }

      const completedThrough = ranges.length ? checkpoint.through : through;
      return {
        events,
        updatedState: {
          ...checkpoint,
          through: completedThrough,
          ...(ranges.length ? { scan: { through, ranges } } : {}),
          seen: pruneSeenEntries(seen.values(), {
            cutoff: completedThrough - overlap,
            maxEntries: maxSeen,
            onOverflow: dropped =>
              ctx.warn({
                reason: 'capsule_poll_seen_limit',
                message: 'Capsule CRM change history exceeded the deduplication limit.',
                dropped
              })
          })
        }
      };
    }
  })
  .routingMatchers(async ctx => [{ site: await getSite(new CapsuleClient(ctx.auth)) }])
  .build();

export const capsuleTriggers = resources.map(resource => {
  const family = resource === 'parties' ? 'party' : 'opportunity';
  return SlateTrigger.create(spec, {
    key: `${family}_changed`,
    name: resource === 'parties' ? 'Party Changed' : 'Opportunity Changed'
  })
    .triggerGroup(capsuleRecords)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['recordId', 'change'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return event.success && event.data.resource === resource;
    })
    .map(async ({ input }) => {
      const { record } = input;
      return {
        id: eventId(input),
        type: `${family}.changed`,
        output: {
          recordId: record.id,
          change:
            Date.parse(record.createdAt) === Date.parse(record.updatedAt)
              ? 'created'
              : 'updated',
          createdAt: record.createdAt,
          updatedAt: record.updatedAt,
          record
        } as const
      };
    })
    .build();
});
