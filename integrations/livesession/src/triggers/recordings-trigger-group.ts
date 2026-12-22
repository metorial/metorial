import { setTimeout } from 'node:timers/promises';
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

const overlap = 60 * 60 * 1000;
const pageSize = 100;
const pageBudget = 20;
const pageSpacingMs = 550; // The default token limit is two requests per second.
const maxPage = 10000;
const id = z.string().min(1);
const recording = z
  .object({
    id,
    website_id: id,
    creation_timestamp: z.number().int().positive(),
    session_url: z.string().nullish(),
    visitor: z.object({ id }).passthrough().nullish()
  })
  .passthrough();
const eventSchema = z.object({
  websiteId: id,
  sessionId: id,
  createdAt: z.number().int().positive(),
  replayUrl: z.string().nullish(),
  visitorId: id.optional(),
  session: recording
});
const selectionSchema = z.object({
  websiteId: id.describe('LiveSession website to watch.')
});
const stateSchema = z.object({
  websiteId: id,
  startedAt: z.number().int(),
  through: z.number().int(),
  seen: z.array(seenEntrySchema),
  scan: z
    .object({
      from: z.number().int(),
      until: z.number().int(),
      nextPage: z.number().int().min(0).max(maxPage),
      resultPageSize: z.number().int().positive()
    })
    .nullish()
});
const listWebsites = async (client: Client) =>
  parseWithServiceError(
    z.array(z.object({ website_id: id, host: z.string() })),
    await client.listWebsites(),
    'LiveSession returned an invalid website list.'
  );
const eventId = (row: z.infer<typeof eventSchema>) =>
  JSON.stringify([row.websiteId, row.sessionId]);

export const recordings = triggerGroup(spec, {
  key: 'recordings',
  name: 'Session Recordings',
  description: 'Watch new recordings for a selected LiveSession website.',
  selectionSchema,
  eventSchema
})
  .selectionOptions({
    websiteId: {
      list: async ctx => {
        if (ctx.input.pageToken != null) {
          throw createApiServiceError('Invalid LiveSession website picker page token.');
        }
        const query = ctx.input.query?.trim().toLowerCase();
        const list = await listWebsites(new Client(ctx.auth.token));
        return {
          options: list
            .filter(
              row => !query || `${row.host} ${row.website_id}`.toLowerCase().includes(query)
            )
            .map(row => ({ value: row.website_id, label: row.host || row.website_id })),
          nextPageToken: null
        };
      }
    }
  })
  .routingMatchers(async ctx =>
    (await listWebsites(new Client(ctx.auth.token))).map(row => ({
      websiteId: row.website_id
    }))
  )
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { websiteId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select an accessible LiveSession website.'
      );
      const client = new Client(ctx.auth.token);
      const now = Math.floor(Date.now() / 1000) * 1000;
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid LiveSession recording checkpoint.'
            );
      if (!saved || saved.websiteId !== websiteId) {
        const websites = await listWebsites(client);
        if (!websites.some(row => row.website_id === websiteId)) {
          throw createApiServiceError(
            'Select a website accessible to this LiveSession token.'
          );
        }
        return {
          events: [],
          updatedState: { websiteId, startedAt: now, through: now, seen: [] }
        };
      }
      if (!saved.scan && now <= saved.through) return { events: [] };
      const { from, until, nextPage } = saved.scan ?? {
        from: Math.max(saved.startedAt, saved.through - overlap),
        until: Math.min(now, saved.through + overlap),
        nextPage: 0
      };
      const seen = new Map(saved.seen.map(entry => [entry.key, entry]));
      const events = [];
      let resultPageSize = saved.scan?.resultPageSize;
      let scan: NonNullable<z.infer<typeof stateSchema>['scan']> | null = null;
      for (let page = nextPage; page < nextPage + pageBudget; page++) {
        if (page > nextPage) await setTimeout(pageSpacingMs);
        const result = parseWithServiceError(
          z.object({
            total: z.number().int().nonnegative(),
            page: z.object({ num: z.number().int(), size: z.number().int().nonnegative() }),
            sessions: z.array(recording)
          }),
          await client.listSessions({
            page,
            size: pageSize,
            dateFrom: new Date(from - 1000).toISOString(),
            dateTo: new Date(until + 1000).toISOString()
          }),
          'LiveSession returned invalid recording data.'
        );
        if (result.page.num !== page)
          throw createApiServiceError('LiveSession returned the wrong session page.');
        resultPageSize ??= result.page.size || pageSize;
        if (result.total > (maxPage + 1) * resultPageSize) {
          throw createApiServiceError(
            'The LiveSession recording window exceeds the provider limit of 10,001 session pages.'
          );
        }
        for (const session of result.sessions) {
          const at = session.creation_timestamp * 1000;
          if (session.website_id !== websiteId || at < from || at > until) continue;
          const payload = {
            websiteId,
            sessionId: session.id,
            createdAt: session.creation_timestamp,
            replayUrl: session.session_url,
            visitorId: session.visitor?.id,
            session
          };
          const idempotencyKey = eventId(payload);
          const key = seenEntryKey(idempotencyKey);
          if (seen.has(key)) continue;
          seen.set(key, { key, at });
          events.push({ payload, idempotencyKey });
        }
        if ((page + 1) * resultPageSize >= result.total) {
          scan = null;
          break;
        }
        if (result.sessions.length === 0) {
          throw createApiServiceError(
            'LiveSession returned an empty session page before the end of the list.'
          );
        }
        scan = { from, until, nextPage: page + 1, resultPageSize };
      }
      const through = scan ? saved.through : until;
      return {
        events,
        updatedState: {
          ...saved,
          through,
          scan,
          seen: pruneSeenEntries(seen.values(), {
            cutoff: through - overlap,
            maxEntries: 10000,
            onOverflow: dropped =>
              ctx.warn({ reason: 'livesession_recordings_seen_limit', dropped })
          })
        }
      };
    }
  })
  .build();

export const sessionRecorded = SlateTrigger.create(spec, {
  key: 'session_recorded',
  name: 'Session Recording Available',
  description: 'Fires when a new recording appears in the LiveSession sessions API.'
})
  .triggerGroup(recordings)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['websiteId', 'sessionId', 'visitorId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'session.recorded', id: eventId(input), output: input }))
  .build();
