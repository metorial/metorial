import {
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { clientFor } from '../lib/client';
import { invalidResponse } from '../lib/errors';
import { statusSchema } from '../lib/schemas';
import { spec } from '../spec';

const kinds = [
  ['job_finished', 'Job Finished', 'job.finished'],
  ['job_failed', 'Job Failed', 'job.failed']
] as const;
const output = z.object({
  jobId: z.string().min(1),
  status: statusSchema,
  tag: z.string().optional(),
  occurredAt: z.iso.datetime({ offset: true })
});
const event = output.extend({
  event: z.enum(['job.finished', 'job.failed'])
});
type JobEvent = z.infer<typeof event>;
const overlap = 15 * 60_000;
const stateSchema = z.object({
  accountId: z.string().min(1),
  environment: z.enum(['production', 'sandbox']),
  start: z.number().int().nonnegative(),
  through: z.number().int().nonnegative(),
  seen: z.array(seenEntrySchema)
});
const eventId = (e: JobEvent) => `${e.event}:${e.jobId}`;
const owner = async (client: ReturnType<typeof clientFor>) => ({
  accountId: (await client.getUser()).id,
  environment: client.environment
});

export const jobEvents = triggerGroup(spec, {
  key: 'job_events',
  name: 'Job Events',
  eventSchema: event
})
  .routingMatchers(async ctx => [await owner(clientFor(ctx))])
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      const client = clientFor(ctx);
      const identity = await owner(client);
      const through = Date.now();
      const saved = stateSchema.nullish().safeParse(ctx.input.state);
      if (!saved.success)
        throw invalidResponse('Invalid saved CloudConvert job event checkpoint.');
      const state = saved.data;
      if (
        !state ||
        state.accountId !== identity.accountId ||
        state.environment !== identity.environment
      ) {
        return {
          events: [],
          updatedState: { ...identity, start: through, through, seen: [] }
        };
      }
      if (through <= state.through) return { events: [] };
      const from = Math.max(state.start, state.through - overlap);
      const seen = new Set(state.seen.map(entry => entry.key));
      const entries = [...state.seen];
      const events: { payload: JobEvent; idempotencyKey: string }[] = [];
      const add = (
        kind: JobEvent['event'],
        job: {
          id: string;
          status: JobEvent['status'];
          tag?: string;
        },
        occurredAt: string | undefined
      ) => {
        if (!occurredAt || !output.shape.occurredAt.safeParse(occurredAt).success)
          throw invalidResponse(
            `CloudConvert omitted or returned an invalid timestamp for ${kind}.`
          );
        const at = Date.parse(occurredAt);
        if (at <= state.start || at < from || at > through) return;
        const payload = {
          event: kind,
          jobId: job.id,
          status: job.status,
          tag: job.tag,
          occurredAt
        };
        const idempotencyKey = eventId(payload);
        const key = seenEntryKey(idempotencyKey);
        if (seen.has(key)) return;
        seen.add(key);
        entries.push({ key, at });
        events.push({ payload, idempotencyKey });
      };
      // The API documents no date filter or stable sort; consume every retained page.
      for (let page = 1; page <= 10; page++) {
        const result = await client.listJobEventsPage(page);
        if (result.meta.current_page !== page)
          throw invalidResponse('CloudConvert returned an unexpected job list page.');
        for (const job of result.data) {
          if (job.status === 'finished') add('job.finished', job, job.ended_at);
          if (job.status === 'error') add('job.failed', job, job.ended_at);
        }
        if (result.links.next === null) {
          events.sort(
            (a, b) => Date.parse(a.payload.occurredAt) - Date.parse(b.payload.occurredAt)
          );
          return {
            events,
            updatedState: {
              ...state,
              through,
              seen: pruneSeenEntries(entries, {
                cutoff: through - overlap,
                maxEntries: 20_000,
                onOverflow: () => {
                  throw invalidResponse(
                    'CloudConvert job event overlap exceeded the state limit.'
                  );
                }
              })
            }
          };
        }
      }
      throw invalidResponse(
        'CloudConvert job list exceeded 10 pages; the checkpoint was not advanced.'
      );
    }
  })
  .build();

export const jobTriggers = kinds.map(([key, name, kind]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(jobEvents)
    .input(event)
    .output(output)
    .eventAttributes(['jobId', 'status', 'tag'])
    .matches(value => {
      const parsed = event.safeParse(value);
      return parsed.success && parsed.data.event === kind;
    })
    .map(async ({ input: { event, ...output } }) => ({
      type: event,
      id: `${event}:${output.jobId}`,
      output
    }))
    .build()
);
