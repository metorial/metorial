import {
  assertNewPageToken,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { clientFor } from '../lib/client';
import { invalid } from '../lib/connection';
import { spec } from '../spec';

const terminal = {
  success: ['workflow_run_succeeded', 'Workflow Run Succeeded', 'n8n.workflow.success'],
  error: ['workflow_run_failed', 'Workflow Run Failed', 'n8n.workflow.failed'],
  crashed: ['workflow_run_failed', 'Workflow Run Failed', 'n8n.workflow.failed'],
  canceled: ['workflow_run_cancelled', 'Workflow Run Cancelled', 'n8n.workflow.cancelled']
} as const;
const status = z.enum(['success', 'error', 'crashed', 'canceled']);
const date = z.iso.datetime({ offset: true });
const recentStartsMs = 6 * 60 * 60_000;
const maxPages = 20;
const pageSize = 250;
const maxSeen = 10_000;
const timestamp = z.number().int().nonnegative();
const checkpoint = z
  .object({
    instance: z.string(),
    activatedAt: timestamp,
    scannedAt: timestamp,
    seen: z.array(seenEntrySchema).max(maxSeen)
  })
  .refine(value => value.scannedAt >= value.activatedAt);
const eventSchema = z.object({
  workflowId: z.string().min(1),
  executionId: z.string().regex(/^[1-9]\d*$/),
  status,
  startedAt: date,
  occurredAt: date,
  mode: z.string().optional()
});
type Event = z.infer<typeof eventSchema>;
const eventId = (event: Event) => event.executionId;

// https://docs.n8n.io/connect/n8n-api/build-and-run/executions/
export const workflowRuns = triggerGroup(spec, {
  key: 'workflow_runs',
  name: 'Workflow Run Events',
  description: 'Watch completed runs that started in the last six hours on this n8n instance.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      const client = clientFor(ctx);
      const instance = client.saved.baseUrl;
      const now = Date.now();
      const cutoff = now - recentStartsMs;
      // n8n releases before the start-date filters reject them, so the window is applied here.
      const query = { includeData: false };
      if (ctx.input.state == null) {
        await client.listExecutions({ ...query, limit: 1 });
        return {
          events: [],
          updatedState: { instance, activatedAt: now, scannedAt: now, seen: [] }
        };
      }

      const saved = checkpoint.safeParse(ctx.input.state);
      if (!saved.success || saved.data.instance !== instance)
        throw invalid(
          'The workflow run checkpoint is invalid or belongs to a different n8n instance.'
        );
      const state = saved.data;
      if (now <= state.scannedAt) return { events: [] };
      const seen = new Map(state.seen.map(entry => [entry.key, entry]));
      const cursors = new Set<string>();
      const executionIds = new Set<string>();
      const events: { payload: Event; idempotencyKey: string }[] = [];
      const commit = () => ({
        events,
        updatedState: {
          ...state,
          scannedAt: now,
          seen: pruneSeenEntries(seen.values(), { cutoff, maxEntries: maxSeen })
        }
      });
      let cursor: string | undefined;
      for (let pageNumber = 0; pageNumber < maxPages; pageNumber++) {
        const page = await client.listExecutions({ ...query, limit: pageSize, cursor });
        let recent = false;
        let older = false;
        for (const execution of page.data) {
          if (executionIds.has(execution.id))
            throw invalid('n8n repeated an execution while paging; progress was not saved.');
          executionIds.add(execution.id);
          // Queued runs have no start yet; a later poll reads them.
          if (execution.startedAt === undefined) continue;
          const started = Date.parse(execution.startedAt);
          if (started < cutoff) {
            older = true;
            continue;
          }
          recent = true;
          if (started > now) continue;
          const outcome = status.safeParse(execution.status);
          // A waiting execution can have stoppedAt, but only the terminal statuses count.
          if (!outcome.success || execution.stoppedAt === undefined) continue;
          const parsed = eventSchema.safeParse({
            workflowId: execution.workflowId,
            executionId: execution.id,
            status: outcome.data,
            startedAt: execution.startedAt,
            occurredAt: execution.stoppedAt,
            mode: execution.mode
          });
          if (!parsed.success)
            throw invalid(
              'n8n returned invalid terminal execution metadata; progress was not saved.'
            );
          const payload = parsed.data;
          const startedAt = Date.parse(payload.startedAt);
          const stoppedAt = Date.parse(payload.occurredAt);
          if (stoppedAt < startedAt)
            throw invalid('n8n returned an execution that stopped before it started.');
          if (stoppedAt <= state.activatedAt || stoppedAt > now) continue;
          const idempotencyKey = eventId(payload);
          const key = seenEntryKey(idempotencyKey);
          if (seen.has(key)) continue;
          seen.set(key, { key, at: startedAt });
          events.push({ payload, idempotencyKey });
        }
        cursor = page.nextCursor;
        // Executions are listed newest first, so a page of only old runs ends the window.
        if (cursor === undefined || (older && !recent)) return commit();
        assertNewPageToken(cursors, cursor, () =>
          invalid('n8n repeated an execution cursor; progress was not saved.')
        );
      }
      // The window is larger than one poll: keep the newest runs instead of stalling.
      ctx.warn('n8n_workflow_runs_page_limit');
      return commit();
    }
  })
  .routingMatchers(async ctx => [{ instance: clientFor(ctx).saved.baseUrl }])
  .build();

export const workflowRunTriggers = (['success', 'error', 'canceled'] as const).map(outcome => {
  const [key, name, type] = terminal[outcome];
  return SlateTrigger.create(spec, { key, name })
    .triggerGroup(workflowRuns)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['workflowId', 'executionId', 'mode', 'status'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && terminal[parsed.data.status][0] === key;
    })
    .map(async ({ input }) => ({ type, id: eventId(input), output: input }))
    .build();
});
