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

const pageSize = 100;
const pageLimit = 50;
const seenLimit = pageSize * pageLimit;
const minute = 60_000;
const overlap = 2 * minute;
const iso = (value: number) => new Date(value).toISOString();
const output = z.object({
  prospectId: z.string().regex(/^[1-9]\d*$/),
  accountId: z.string().optional(),
  ownerId: z.string().optional(),
  firstName: z.string().nullish(),
  lastName: z.string().nullish(),
  updatedAt: z.string().datetime({ offset: true })
});
const eventSchema = output.extend({ type: z.literal('prospect.changed') });
type ProspectEvent = z.infer<typeof eventSchema>;
const eventId = (event: ProspectEvent) => `${event.prospectId}:${event.updatedAt}`;
const attributes = z.object({
  firstName: z.string().nullish(),
  lastName: z.string().nullish(),
  updatedAt: z.string().datetime({ offset: true })
});
const cursorSchema = z
  .string()
  .min(1)
  .max(8192)
  .refine(value => !/[\r\n]/.test(value));
const stateSchema = z
  .object({
    startedAt: z.number().int().nonnegative(),
    through: z.number().int().nonnegative(),
    seen: z.array(seenEntrySchema).max(seenLimit),
    pending: z
      .object({
        until: z.number().int().nonnegative(),
        cursor: cursorSchema,
        lastId: output.shape.prospectId.optional(),
        recentCursors: z.array(z.string().min(1)).max(pageLimit),
        seen: z.array(seenEntrySchema).max(seenLimit)
      })
      .optional()
  })
  .refine(
    value =>
      value.startedAt <= value.through &&
      (!value.pending || value.pending.until > value.through)
  );

export const prospectEvents = triggerGroup(spec, {
  key: 'prospects',
  name: 'Prospect Events',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const state = parseWithServiceError(
        stateSchema.nullable(),
        ctx.input.state ?? null,
        'The Outreach prospect checkpoint is invalid.'
      );
      const now = Date.now();
      const until = state?.pending?.until ?? now - minute;
      if (!state)
        return { events: [], updatedState: { startedAt: now, through: now, seen: [] } };
      if (state.through >= until) return { events: [] };
      const from = Math.max(state.startedAt, state.through - overlap);
      const client = new Client({ token: ctx.auth.token });
      const seen = new Map(
        [...state.seen, ...(state.pending?.seen ?? [])].map(entry => [entry.key, entry])
      );
      const cursors = new Set(state.pending?.recentCursors);
      const events: { payload: ProspectEvent; idempotencyKey: string }[] = [];
      let cursor = state.pending?.cursor;
      let lastId = state.pending?.lastId;
      if (cursor) cursors.add(seenEntryKey(cursor));
      const checkpointSeen = () =>
        pruneSeenEntries(seen.values(), {
          cutoff: until - overlap,
          maxEntries: seenLimit,
          onOverflow: () => ctx.warn('outreach_prospect_overlap_capacity')
        });
      for (let page = 0; page < pageLimit; page++) {
        const result = await client.listResources('prospects', {
          'page[limit]': String(pageSize),
          ...(cursor ? { 'page[after]': cursor } : {}),
          'fields[prospect]': 'firstName,lastName,updatedAt,account,owner',
          sort: 'id',
          count: 'false',
          newFilterSyntax: 'true',
          'filter[updatedAt][gte]': iso(from),
          'filter[updatedAt][lte]': iso(until)
        });
        for (const row of result.records) {
          const rowId = parseWithServiceError(
            output.shape.prospectId,
            row.id,
            'Outreach returned an invalid prospect ID.'
          );
          if (lastId && BigInt(rowId) <= BigInt(lastId))
            throw createApiServiceError('Outreach returned prospects out of ID order.');
          lastId = rowId;
          const value = parseWithServiceError(
            attributes,
            row.attributes,
            'Outreach returned a prospect without a valid update timestamp.'
          );
          const at = Date.parse(value.updatedAt);
          if (at < from || at >= until) continue;
          const account = row.relationships?.account?.data;
          const owner = row.relationships?.owner?.data;
          const payload: ProspectEvent = {
            type: 'prospect.changed',
            prospectId: rowId,
            firstName: value.firstName,
            lastName: value.lastName,
            updatedAt: iso(at),
            accountId: account && !Array.isArray(account) ? account.id : undefined,
            ownerId: owner && !Array.isArray(owner) ? owner.id : undefined
          };
          const idempotencyKey = eventId(payload);
          const key = seenEntryKey(idempotencyKey);
          if (seen.has(key)) continue;
          seen.set(key, { key, at });
          events.push({ payload, idempotencyKey });
        }
        if (!result.hasMore) {
          return {
            events,
            updatedState: {
              startedAt: state.startedAt,
              through: until,
              seen: checkpointSeen()
            }
          };
        }
        const next = cursorSchema.safeParse(result.nextPageAfter);
        if (!next.success || cursors.has(seenEntryKey(next.data)))
          throw createApiServiceError('Outreach returned an invalid prospect continuation.');
        cursor = next.data;
        cursors.add(seenEntryKey(cursor));
      }
      if (!cursor)
        throw createApiServiceError('Outreach did not return a prospect continuation.');
      return {
        events,
        updatedState: {
          ...state,
          pending: {
            until,
            cursor,
            lastId,
            recentCursors: [...cursors].slice(-pageLimit),
            seen: checkpointSeen()
          }
        }
      };
    }
  })
  // The runtime routes each poll to its own connection; OAuth REST has no documented identity shape.
  .routingMatchers(async () => [])
  .build();

export const prospectChanged = SlateTrigger.create(spec, {
  key: 'prospect_changed',
  name: 'Prospect Changed',
  description: 'Fires when a new or updated prospect is observed in Outreach.'
})
  .triggerGroup(prospectEvents)
  .input(eventSchema)
  .output(output)
  .eventAttributes(['prospectId', 'accountId', 'ownerId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { type, ...data } }) => ({
    type,
    id: eventId({ type, ...data }),
    output: data
  }))
  .build();
