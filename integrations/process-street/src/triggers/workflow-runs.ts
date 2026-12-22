import {
  assertNewPageToken,
  createApiServiceError,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { getNextCursor } from '../lib/pagination';
import { spec } from '../spec';

const date = z.iso.datetime({ offset: true });
const opaqueId = z.string().min(1);
const maxPages = 20;
const cursorSchema = z.string().min(1).max(4096);
const runStatus = z.enum(['Active', 'Completed', 'Archived']);
const checkpoint = z.object({
  from: z.iso.datetime(),
  pending: z
    .object({
      until: z.iso.datetime(),
      cursor: cursorSchema,
      previousTime: z.number().int().optional(),
      recent: z.array(z.string().regex(/^[A-Za-z0-9_-]{16}$/)).max(maxPages * 2)
    })
    .optional()
});
const listPage = z.object({
  data: z.array(
    z.object({
      id: opaqueId,
      workflowId: opaqueId,
      name: z.string().nullish(),
      status: z.string(),
      audit: z.object({ createdDate: date, updatedDate: date, createdById: opaqueId })
    })
  ),
  links: z.array(z.object({ name: z.string(), href: z.string() })).optional()
});
const eventSchema = z.object({
  workflowRunId: opaqueId,
  workflowId: opaqueId,
  name: z.string().nullish(),
  status: runStatus,
  createdAt: date,
  createdById: opaqueId
});
const failure = (message: string) =>
  createApiServiceError(message, { reason: 'process_street_run_poll' });

export const workflowRuns = triggerGroup(spec, {
  key: 'workflow_runs',
  name: 'Workflow Runs',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const now = Date.now();
      if (ctx.input.state == null)
        return { events: [], updatedState: { from: new Date(now).toISOString() } };
      const saved = checkpoint.safeParse(ctx.input.state);
      if (!saved.success || Date.parse(saved.data.from) > now)
        throw failure('The saved Process Street run checkpoint is invalid.');
      const from = Date.parse(saved.data.from);
      const availableUntil = now - 60_000;
      const through = saved.data.pending
        ? Date.parse(saved.data.pending.until)
        : availableUntil;
      if (saved.data.pending && (through <= from || through > availableUntil))
        throw failure('The pending Process Street workflow run window is invalid.');
      if (through <= from) return { events: [] };
      const client = new Client(ctx.auth);
      const events = new Map<string, z.infer<typeof eventSchema>>();
      const seen = new Set(saved.data.pending?.recent);
      let cursor = saved.data.pending?.cursor;
      if (cursor) seen.add(seenEntryKey(cursor));
      let previousTime = saved.data.pending?.previousTime ?? Number.POSITIVE_INFINITY;
      const mappedEvents = () =>
        [...events].map(([idempotencyKey, payload]) => ({ idempotencyKey, payload }));
      const finish = () => ({
        events: mappedEvents(),
        updatedState: { from: new Date(through).toISOString() }
      });
      for (let index = 0; index < maxPages; index++) {
        // The API filters by updatedDate, not createdDate. A lower bound includes
        // new rows even if they were edited later; an upper bound could hide them.
        const page = listPage.safeParse(
          await client.listWorkflowRunsPage({
            updatedDateFrom: saved.data.from,
            cursor
          })
        );
        if (!page.success)
          throw failure('Process Street returned an invalid workflow run page.');
        for (const run of page.data.data) {
          const created = Date.parse(run.audit.createdDate);
          if (created > previousTime)
            throw failure('Process Street returned workflow runs out of order.');
          previousTime = created;
          if (created < from) return finish(); // Documented newest-first creation ordering.
          if (created >= through) continue;
          // A deleted or unknown status skips that run rather than failing every later poll.
          const status = runStatus.safeParse(run.status);
          if (!status.success) continue;
          events.set(run.id, {
            workflowRunId: run.id,
            workflowId: run.workflowId,
            name: run.name,
            status: status.data,
            createdAt: run.audit.createdDate,
            createdById: run.audit.createdById
          });
        }
        cursor = getNextCursor(page.data);
        if (!cursor) return finish();
        if (!cursorSchema.safeParse(cursor).success)
          throw failure('Process Street returned an invalid workflow run cursor.');
        assertNewPageToken(seen, seenEntryKey(cursor), () =>
          failure('Process Street repeated a workflow run cursor.')
        );
      }
      if (!cursor) throw failure('Process Street omitted the next workflow run cursor.');
      return {
        events: mappedEvents(),
        updatedState: {
          from: saved.data.from,
          pending: {
            until: new Date(through).toISOString(),
            cursor,
            ...(Number.isFinite(previousTime) ? { previousTime } : {}),
            recent: [...seen].slice(-maxPages * 2)
          }
        }
      };
    }
  })
  .routingMatchers(async ctx => [
    { connectionKey: seenEntryKey(`process-street:poll:${ctx.auth.token}`) }
  ])
  .build();

export const workflowRunCreated = SlateTrigger.create(spec, {
  key: 'workflow_run_created',
  name: 'Workflow Run Created',
  description: 'A new workflow run appeared in Process Street.'
})
  .triggerGroup(workflowRuns)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['workflowId', 'workflowRunId', 'status'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    id: input.workflowRunId,
    type: 'workflow_run.created',
    output: input
  }))
  .build();
