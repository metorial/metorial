import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const searchId = z.number().int().positive();
const selection = z.object({
  searchId: searchId.describe('Saved Papertrail search to monitor.')
});
const cursor = z.string().regex(/^\d{1,20}$/);
const checkpoint = z.object({
  searchId,
  scope: z.string().min(1),
  after: z.number().int().nonnegative(),
  pending: z.object({ through: z.number().int().positive(), beforeId: cursor }).optional()
});
const output = z.object({
  eventId: cursor,
  searchId,
  sourceId: searchId,
  sourceName: z.string(),
  hostname: z.string(),
  program: z.string().nullable(),
  severity: z.string(),
  facility: z.string(),
  message: z.string(),
  receivedAt: z.iso.datetime({ offset: true })
});
const event = output.extend({ kind: z.literal('log.matched') });
const pageBudget = 3;
const matcher = (token: string) => ({
  credentialId: createHash('sha256').update(token).digest('hex')
});
const pollError = (message: string) =>
  createApiServiceError(message, { reason: 'papertrail_log_poll_invalid' });

// https://www.papertrail.com/help/search-api/#retrieving-events-for-a-time-period
export const logEvents = triggerGroup(spec, {
  key: 'log_events',
  name: 'Log Events',
  description: 'Watch for new log messages that match a saved Papertrail search.',
  selectionSchema: selection,
  eventSchema: event
})
  .selectionOptions({
    searchId: {
      list: async ctx => {
        if (ctx.input.pageToken != null) throw pollError('Invalid saved search page token.');
        const query = ctx.input.query?.trim().toLowerCase();
        const searches = await new Client(ctx.auth).listSavedSearches();
        return {
          options: searches
            .filter(search => !query || search.name.toLowerCase().includes(query))
            .map(search => ({ value: search.id, label: search.name })),
          nextPageToken: null
        };
      }
    }
  })
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { searchId } = parseWithServiceError(
        selection,
        ctx.input.selection,
        'Select a saved Papertrail search.'
      );
      const client = new Client(ctx.auth);
      const now = Math.floor(Date.now() / 1000);
      const search = await client.getSavedSearch(searchId);
      if (search.id !== searchId)
        throw pollError('Papertrail returned a different saved search.');
      const scope = createHash('sha256')
        .update(
          JSON.stringify([
            matcher(ctx.auth.token).credentialId,
            search.query,
            search.group?.id
          ])
        )
        .digest('hex');
      const saved =
        ctx.input.state == null
          ? undefined
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'Invalid Papertrail log checkpoint.'
            );
      if (saved && saved.searchId !== searchId)
        throw pollError('The checkpoint belongs to a different saved search.');
      if (!saved || saved.scope !== scope)
        return { events: [], updatedState: { searchId, scope, after: now } };
      const { after } = saved;
      const through = saved.pending?.through ?? Math.min(now - 30, after + 3600);
      if (saved.pending && through <= after) throw pollError('Invalid Papertrail log window.');
      if (through <= after) return { events: [] };
      let beforeId = saved.pending?.beforeId;
      const events = new Map<
        string,
        { payload: z.infer<typeof event>; idempotencyKey: string }
      >();
      for (let page = 0; page < pageBudget; page++) {
        const result = await client.searchEvents({
          query: search.query,
          groupId: search.group?.id,
          minTime: after,
          ...(beforeId === undefined ? { maxTime: through } : { maxId: beforeId }),
          tail: false,
          limit: 1000
        });
        for (const row of result.events) {
          const eventId = parseWithServiceError(
            cursor,
            String(row.id),
            'Papertrail returned an invalid event ID.'
          );
          const received = Date.parse(row.received_at);
          if (!Number.isFinite(received))
            throw pollError('Papertrail returned an invalid log timestamp.');
          // With both bounds set, the API can repeat the previous page's last event.
          if (beforeId !== undefined && BigInt(eventId) >= BigInt(beforeId)) continue;
          if (received < after * 1000 || received >= through * 1000) continue;
          const payload = parseWithServiceError(
            event,
            {
              kind: 'log.matched',
              eventId,
              searchId,
              sourceId: row.source_id,
              sourceName: row.source_name,
              hostname: row.hostname,
              program: row.program ?? null,
              severity: row.severity,
              facility: row.facility,
              message: row.message,
              receivedAt: row.received_at
            },
            'Papertrail returned an invalid log match.'
          );
          events.set(eventId, { payload, idempotencyKey: `${searchId}:${eventId}` });
        }
        // A time-bounded search can finish without reaching the start or end of retention,
        // so only the limit flags mean that results are partial.
        if (!result.reached_time_limit && !result.reached_record_limit) {
          return {
            events: [...events.values()],
            updatedState: { searchId, scope, after: through }
          };
        }
        const next = parseWithServiceError(
          cursor,
          String(result.min_id),
          'Papertrail omitted the partial search cursor.'
        );
        if (beforeId !== undefined && BigInt(next) >= BigInt(beforeId))
          throw pollError('Papertrail did not advance the partial search cursor.');
        beforeId = next;
      }
      return {
        events: [...events.values()],
        updatedState: { searchId, scope, after, pending: { through, beforeId } }
      };
    }
  })
  .routingMatchers(async ctx => [matcher(ctx.auth.token)])
  .build();

export const logMatched = SlateTrigger.create(spec, {
  key: 'log_matched',
  name: 'Log Matched',
  description: 'Runs when a new log message matches the selected saved search.'
})
  .triggerGroup(logEvents)
  .input(event)
  .output(output)
  .eventAttributes(['searchId', 'sourceId', 'severity', 'program'])
  .matches(value => event.safeParse(value).success)
  .map(async ({ input: { kind, ...rest } }) => ({
    type: kind,
    id: `${rest.searchId}:${rest.eventId}`,
    output: rest
  }))
  .build();
