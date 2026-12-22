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

const pageSize = 100;
const pageLimit = 5;
const maxSeen = 3000;
const overlapMs = 60 * 60_000;
const time = z.iso.datetime({ offset: true });
const kind = z.enum(['call.created', 'call.updated', 'meeting_event.created']);
type Kind = z.infer<typeof kind>;
const rowSchema = z.object({
  uuid: z.uuid(),
  created_at: time,
  updated_at: time.nullish(),
  start_time: time.nullish(),
  end_time: time.nullish()
});
const pageSchema = z.object({
  data: z.array(rowSchema).max(pageSize),
  pagination: z.object({
    page: z.int().positive(),
    items: z.int().positive().max(pageSize),
    count: z.int().nonnegative(),
    pages: z.int().nonnegative().optional()
  })
});
const outputSchema = z.object({
  id: z.uuid(),
  createdAt: time,
  updatedAt: time.nullable(),
  startTime: time.nullable(),
  endTime: time.nullable()
});
const eventSchema = outputSchema.extend({ type: kind });
const stateSchema = z
  .object({
    scope: z.string().min(1),
    activatedAt: z.int().nonnegative(),
    through: z.int().nonnegative(),
    seen: z.array(seenEntrySchema).max(maxSeen)
  })
  .refine(value => value.through >= value.activatedAt);
type Activity = z.infer<typeof eventSchema>;
const eventId = (value: Activity) =>
  value.type === 'call.updated'
    ? JSON.stringify([value.type, value.id, value.updatedAt])
    : value.id;
const credentialScope = (token: string) =>
  createHash('sha256').update(token).digest('base64url');

async function poll(token: string, value: unknown, source: 'calls' | 'meetings') {
  const saved = parseWithServiceError(
    stateSchema.nullish(),
    value,
    'Invalid saved Leexi activity checkpoint.'
  );
  const scope = source;
  if (saved && saved.scope !== scope)
    throw createApiServiceError('The Leexi checkpoint belongs to a different source.');
  const now = Math.max(Date.now(), saved?.through ?? 0);
  const lower = saved ? Math.max(saved.activatedAt + 1, saved.through - overlapMs) : now;
  const seen = new Map(
    saved?.seen.filter(entry => entry.at >= lower).map(entry => [entry.key, entry])
  );
  const events: { idempotencyKey: string; payload: Activity }[] = [];
  const client = new Client(token);
  const scans: Kind[] =
    source === 'calls' ? ['call.created', 'call.updated'] : ['meeting_event.created'];

  for (const type of scans) {
    const field = type === 'call.updated' ? 'updated_at' : 'created_at';
    const order = `${field} desc`;
    let previous = Number.POSITIVE_INFINITY;
    for (let page = 1; page <= pageLimit; page++) {
      const query = { page, items: pageSize, order };
      const response = parseWithServiceError(
        pageSchema,
        await (source === 'calls'
          ? client.listCallEvents({
              ...query,
              dateFilter: field,
              from: new Date(lower - 1).toISOString(),
              to: new Date(now + 1).toISOString()
            })
          : client.listMeetingEventActivity(query)),
        'Leexi returned an invalid activity list.'
      );
      if (response.pagination.page !== page)
        throw createApiServiceError('Leexi returned an unexpected activity page.');
      if (!saved) break;
      let reachedHistory = false;
      for (const row of response.data) {
        const stamp = row[field];
        if (!stamp)
          throw createApiServiceError(
            'Leexi returned an activity without its sort timestamp.'
          );
        const at = Date.parse(stamp);
        if (at > previous)
          throw createApiServiceError(
            'Leexi did not return activities in descending timestamp order.'
          );
        previous = at;
        if (at < lower) {
          reachedHistory = true;
          continue;
        }
        if (at > now || (type === 'call.updated' && at <= Date.parse(row.created_at)))
          continue;
        const payload = {
          type,
          id: row.uuid,
          createdAt: row.created_at,
          updatedAt: row.updated_at ?? null,
          startTime: row.start_time ?? null,
          endTime: row.end_time ?? null
        };
        const idempotencyKey = eventId(payload);
        const key = seenEntryKey(idempotencyKey);
        if (!seen.has(key)) {
          seen.set(key, { key, at });
          events.push({ idempotencyKey, payload });
        }
      }
      const { count, items, pages } = response.pagination;
      if (reachedHistory || page >= (pages ?? Math.ceil(count / items))) break;
      if (page === pageLimit)
        throw createApiServiceError(
          'The Leexi activity window exceeded five pages. The checkpoint was not advanced.'
        );
    }
  }
  return {
    events,
    updatedState: {
      scope,
      activatedAt: saved?.activatedAt ?? now,
      through: now,
      seen: pruneSeenEntries(seen.values(), {
        cutoff: now - overlapMs,
        maxEntries: maxSeen,
        onOverflow: () => {
          throw createApiServiceError(
            'The Leexi activity scan exceeded its saved history limit.'
          );
        }
      })
    }
  };
}

export const callActivity = triggerGroup(spec, {
  key: 'call_activity',
  name: 'Call Activity',
  description:
    'Watch calls visible to the connected Leexi API key for new or changed records.',
  eventSchema
})
  .routingMatchers(async ({ auth }) => [{ credentialScope: credentialScope(auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: ({ auth, input }) => poll(auth.token, input.state, 'calls')
  })
  .build();

export const meetingEventActivity = triggerGroup(spec, {
  key: 'meeting_event_activity',
  name: 'Meeting Event Activity',
  description:
    'Watch for newly created meeting records available to the connected Leexi API key.',
  eventSchema
})
  .routingMatchers(async ({ auth }) => [{ credentialScope: credentialScope(auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: ({ auth, input }) => poll(auth.token, input.state, 'meetings')
  })
  .build();

export const activityTriggers = (
  [
    [callActivity, 'call.created', 'call_created', 'Call Created'],
    [callActivity, 'call.updated', 'call_updated', 'Call Updated'],
    [
      meetingEventActivity,
      'meeting_event.created',
      'meeting_event_created',
      'Meeting Event Created'
    ]
  ] as const
).map(([group, type, key, name]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(group)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['id'])
    .matches(value => {
      const parsed = eventSchema.safeParse(value);
      return parsed.success && parsed.data.type === type;
    })
    .map(async ({ input: { type, ...output } }) => ({
      type,
      id: eventId({ type, ...output }),
      output
    }))
    .build()
);
