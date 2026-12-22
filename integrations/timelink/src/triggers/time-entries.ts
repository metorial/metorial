import {
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { CurrentClient } from '../lib/current-client';
import { spec } from '../spec';

const overlap = 30 * 60_000;
const outputSchema = z.object({
  timeEntryId: z.string().describe('Time entry ID'),
  createdAt: z.string().describe('Creation timestamp'),
  userId: z.string().nullable().describe('User the entry belongs to'),
  clientId: z.string().nullable().describe('Client ID'),
  projectId: z.string().nullable().describe('Project ID'),
  serviceId: z.string().nullable().describe('Service ID'),
  description: z.string().nullable().describe('Entry description'),
  billable: z.boolean().nullable().describe('Whether the entry is billable'),
  startedAt: z.string().nullable().describe('Start timestamp'),
  endedAt: z.string().nullable().describe('End timestamp, null while the timer runs')
});
const stateSchema = z.object({
  start: z.number(),
  since: z.number(),
  seen: z.array(z.object({ key: z.string(), at: z.number() }))
});

let text = (value: unknown) => (typeof value === 'string' && value ? value : null);

export let timeEntryEvents = triggerGroup(spec, {
  key: 'time_entry_events',
  name: 'Time Entry Events',
  eventSchema: outputSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let now = Date.now();
      if (ctx.input.state == null) {
        return { events: [], updatedState: { start: now, since: now, seen: [] } };
      }
      let state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'The saved Timelink time entry checkpoint is invalid.'
      );
      let from = Math.max(state.start, state.since - overlap);
      let client = new CurrentClient(ctx.auth);
      let createdAt = (record: Record<string, unknown>) =>
        Date.parse(String(record.created_at));
      let read = async (limit: number) => {
        let page = await client.listRecords('timeEntries', {
          orders: [{ column: 'id', direction: 'desc' }],
          limit
        });
        let total = Number(page.pagination?.total ?? page.records.length);
        let oldest = page.records.at(-1);
        return {
          records: page.records,
          complete: total <= page.records.length || !oldest || createdAt(oldest) < from
        };
      };
      let result = await read(100);
      if (!result.complete) result = await read(1000);
      // The list has no offset, so failing here would repeat on every later check.
      if (!result.complete) ctx.warn('timelink_time_entries_truncated');

      let seen = new Set(state.seen.map(entry => entry.key));
      let fresh: { key: string; at: number }[] = [];
      let events: { payload: z.infer<typeof outputSchema>; idempotencyKey: string }[] = [];
      for (let record of [...result.records].reverse()) {
        let id = String(record.id);
        let at = createdAt(record);
        let key = seenEntryKey(id);
        if (!(at >= from) || seen.has(key)) continue;
        seen.add(key);
        fresh.push({ key, at });
        events.push({
          idempotencyKey: id,
          payload: {
            timeEntryId: id,
            createdAt: String(record.created_at),
            userId: text(record.user_id),
            clientId: text(record.client_id),
            projectId: text(record.project_id),
            serviceId: text(record.service_id),
            description: text(record.description),
            billable: typeof record.billable === 'boolean' ? record.billable : null,
            startedAt: text(record.started_at),
            endedAt: text(record.ended_at)
          }
        });
      }
      return {
        events,
        updatedState: {
          start: state.start,
          since: now,
          seen: pruneSeenEntries([...state.seen, ...fresh], {
            cutoff: now - overlap,
            maxEntries: 5000
          })
        }
      };
    }
  })
  .build();

export let timeEntryCreated = SlateTrigger.create(spec, {
  key: 'time_entry_created',
  name: 'New Time Entry',
  description: 'Triggers when a time entry is created, including a newly started timer.'
})
  .triggerGroup(timeEntryEvents)
  .input(outputSchema)
  .output(outputSchema)
  .matches(payload => outputSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'time_entry.created',
    id: input.timeEntryId,
    output: input
  }))
  .build();
