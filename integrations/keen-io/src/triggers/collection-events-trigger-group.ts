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
import { createClient } from '../lib/client';
import { spec } from '../spec';

const overlap = 60 * 60 * 1000;
const pageLimit = 1001;
const requestBudget = 24;
const timestamp = z.iso.datetime({ offset: true });
const keenEvent = z
  .object({
    keen: z.object({ id: z.string().min(1), timestamp, created_at: timestamp }).passthrough()
  })
  .passthrough();
const eventSchema = z.object({
  projectId: z.string().min(1),
  collection: z.string().min(1),
  eventId: z.string().min(1),
  timestamp,
  createdAt: timestamp,
  event: keenEvent
});
const selectionSchema = z.object({
  collection: z.string().min(1).describe('Keen event collection to watch.')
});
const windowSchema = z
  .tuple([z.number().int(), z.number().int()])
  .refine(([start, end]) => start < end);
const stateSchema = z.object({
  projectId: z.string(),
  collection: z.string(),
  startedAt: z.number().int(),
  through: z.number().int(),
  seen: z.array(seenEntrySchema),
  scan: z.object({ until: z.number().int(), pending: z.array(windowSchema).min(1) }).nullish()
});
const eventId = (row: z.infer<typeof eventSchema>) =>
  JSON.stringify([row.projectId, row.collection, row.eventId]);

export const collectionEvents = triggerGroup(spec, {
  key: 'collection_events',
  name: 'Collection Events',
  description: 'Watch events recorded in a selected Keen collection.',
  selectionSchema,
  eventSchema
})
  .selectionOptions({
    collection: {
      list: async ctx => {
        if (ctx.input.pageToken != null) {
          throw createApiServiceError('Invalid Keen collection picker page token.');
        }
        const client = createClient(ctx);
        const rows = parseWithServiceError(
          z.array(z.object({ name: z.string().min(1) })),
          await client.listEventCollections(),
          'Keen returned an invalid collection list.'
        );
        const query = ctx.input.query?.trim().toLowerCase();
        return {
          options: rows
            .filter(row => !query || row.name.toLowerCase().includes(query))
            .map(row => ({ value: row.name, label: row.name })),
          nextPageToken: null
        };
      }
    }
  })
  .routingMatchers(async ctx => [{ projectId: createClient(ctx).projectId }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      if (ctx.auth.keyType === 'write') {
        throw createApiServiceError('Use a Keen key with permission to extract events.');
      }
      const { collection } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a Keen event collection to watch.'
      );
      const client = createClient(ctx);
      const { projectId } = client;
      const now = Date.now();
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid Keen event checkpoint.'
            );
      if (!saved || saved.collection !== collection || saved.projectId !== projectId) {
        return {
          events: [],
          updatedState: { projectId, collection, startedAt: now, through: now, seen: [] }
        };
      }
      if (!saved.scan && now <= saved.through) return { events: [] };
      const until = saved.scan?.until ?? Math.min(now, saved.through + overlap);
      const pending: [number, number][] = saved.scan
        ? [...saved.scan.pending]
        : [[Math.max(saved.startedAt, saved.through - overlap), until]];
      const seen = new Map(saved.seen.map(entry => [entry.key, entry]));
      const events = [];
      for (let requests = 0; requests < requestBudget; requests++) {
        const window = pending.pop();
        if (!window) break;
        const [start, end] = window;
        const response = await client.extractEvents(collection, {
          timeframe: {
            start: new Date(start).toISOString(),
            end: new Date(end).toISOString()
          },
          latest: pageLimit
        });
        const { result } = parseWithServiceError(
          z.object({ result: z.array(keenEvent) }),
          response,
          'Keen returned invalid extraction results.'
        );
        if (result.length >= pageLimit) {
          const split = start + Math.floor((end - start) / 2);
          if (split === start) {
            throw createApiServiceError(
              'Keen polling supports up to 1,000 events per millisecond in a collection.'
            );
          }
          pending.push([split, end], [start, split]);
          continue;
        }
        for (const event of result) {
          const at = Date.parse(event.keen.timestamp);
          if (at < start || at >= end) continue;
          const payload = {
            projectId,
            collection,
            eventId: event.keen.id,
            timestamp: event.keen.timestamp,
            createdAt: event.keen.created_at,
            event
          };
          const idempotencyKey = eventId(payload);
          const key = seenEntryKey(idempotencyKey);
          if (seen.has(key)) continue;
          seen.set(key, { key, at });
          events.push({ payload, idempotencyKey });
        }
      }
      const scan = pending.length ? { until, pending } : null;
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
              ctx.warn({ reason: 'keen_collection_events_seen_limit', dropped })
          })
        }
      };
    }
  })
  .build();

export const eventRecorded = SlateTrigger.create(spec, {
  key: 'event_recorded',
  name: 'Collection Event Recorded',
  description: 'Fires when an event is observed in the selected Keen collection.'
})
  .triggerGroup(collectionEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['projectId', 'collection'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'event.recorded', id: eventId(input), output: input }))
  .build();
