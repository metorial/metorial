import {
  assertNewPageToken,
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

const minute = 60_000;
const overlap = 30 * minute;
const maxPages = 30;
const maxSeen = 10_000;
const timestamp = z.iso.datetime({ offset: true });
const sessionUuid = z.uuid();
const sessionSchema = z.object({
  sessionId: sessionUuid,
  spaceId: z.uuid().optional(),
  name: z.string().nullable(),
  startTime: timestamp,
  endTime: timestamp
});
const eventSchema = sessionSchema.extend({ event: z.literal('session.ended') });
const stateSchema = z.object({
  through: z.number().int().nonnegative(),
  seen: z.array(seenEntrySchema).max(maxSeen)
});

export let sessionEvents = triggerGroup(spec, {
  key: 'session_events',
  name: 'Session Events',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved Lessonspace session checkpoint is invalid.'
            );
      let now = Date.now();
      let readyThrough = now - 2 * minute;
      if (state && readyThrough <= state.through) return { events: [] };
      let from = (state?.through ?? readyThrough) - overlap;
      let through = Math.min(readyThrough, (state?.through ?? readyThrough) + 60 * minute);
      let seen = new Map(state?.seen.map(entry => [entry.key, entry]));
      let pages = new Set<string>();
      let sessionIds = new Set<string>();
      let total: number | undefined;
      let events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let client = new Client(ctx.auth);

      for (let page = 1; page <= maxPages; page++) {
        let response = await client.listSessions({
          page,
          endTimeAfter: new Date(from).toISOString(),
          endTimeBefore: new Date(through).toISOString(),
          includeSingleUser: true
        });
        if (!Number.isSafeInteger(response.count) || response.count < 0) {
          throw createApiServiceError('Lessonspace returned an invalid session count.');
        }
        total ??= response.count;
        if (response.count !== total) {
          throw createApiServiceError(
            'Lessonspace changed the session count during pagination.'
          );
        }

        for (let session of response.results) {
          // Reconcile all returned rows, including ones filtered out of the event stream.
          // The API reference marks uuid nullable: such a row counts but cannot be reported.
          let sessionId =
            session.uuid == null
              ? null
              : parseWithServiceError(
                  sessionUuid,
                  session.uuid,
                  'Lessonspace returned an invalid session UUID.'
                ).toLowerCase();
          let rowKey = sessionId ?? `id:${session.id}`;
          if (sessionIds.has(rowKey)) {
            throw createApiServiceError(
              'Lessonspace repeated a session UUID during pagination.'
            );
          }
          sessionIds.add(rowKey);
          if (sessionIds.size > total) {
            throw createApiServiceError(
              'Lessonspace returned more sessions than its reported count.'
            );
          }

          if (session.endTime === null) continue;
          if (sessionId === null) {
            ctx.warn('lessonspace_session_uuid_missing');
            continue;
          }
          let output = parseWithServiceError(
            sessionSchema,
            {
              sessionId,
              spaceId: session.space?.id,
              name: session.name,
              startTime: session.startTime,
              endTime: session.endTime
            },
            'Lessonspace returned an invalid session.'
          );
          let at = Date.parse(output.endTime);
          if (at <= from || at >= through) continue;
          let idempotencyKey = `session.ended:${output.sessionId}`;
          let key = seenEntryKey(idempotencyKey);
          if (seen.has(key)) continue;
          seen.set(key, { key, at });
          if (state)
            events.push({ payload: { ...output, event: 'session.ended' }, idempotencyKey });
        }
        if (response.next === null) {
          if (sessionIds.size !== total) {
            throw createApiServiceError(
              'Lessonspace returned fewer sessions than its reported count.'
            );
          }
          return {
            events,
            updatedState: {
              through,
              seen: pruneSeenEntries(seen.values(), {
                cutoff: through - overlap,
                maxEntries: maxSeen,
                onOverflow: dropped =>
                  ctx.warn(`lessonspace_session_seen_limit: dropped ${dropped} entries`)
              })
            }
          };
        }
        // Request the next page on the authenticated endpoint, never follow a provider URL.
        let next = parseWithServiceError(
          z.string().min(1),
          response.next,
          'Lessonspace returned an invalid session continuation.'
        );
        assertNewPageToken(pages, next, () =>
          createApiServiceError('Lessonspace repeated the next session page.')
        );
      }
      throw createApiServiceError('The Lessonspace session window exceeded the page limit.');
    }
  })
  .routingMatchers(async ctx => [
    { organisationConnection: seenEntryKey(`lessonspace:${ctx.auth.token}`) }
  ])
  .build();

export let sessionEnded = SlateTrigger.create(spec, {
  key: 'session_ended',
  name: 'Session Ended'
})
  .triggerGroup(sessionEvents)
  .input(eventSchema)
  .output(sessionSchema)
  .eventAttributes(['sessionId', 'spaceId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { event, ...output } }) => ({
    type: event,
    id: `${event}:${output.sessionId}`,
    output
  }))
  .build();
