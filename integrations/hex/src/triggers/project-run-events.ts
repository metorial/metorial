import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { baseUrl, Client } from '../lib/client';
import { spec } from '../spec';

const uuid = z
  .string()
  .regex(/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i)
  .toLowerCase();
const date = z.iso.datetime({ offset: true });
const terminal = z.enum(['COMPLETED', 'ERRORED', 'KILLED', 'UNABLE_TO_ALLOCATE_KERNEL']);
const activeStatus = z.enum(['PENDING', 'RUNNING']);
const windowMs = 24 * 60 * 60_000;
const pageSize = 100;
const pageLimit = 5;
const maxSeen = 2500;
const instant = z.number().int().nonnegative();
const selectionSchema = z.object({
  projectId: uuid.describe('Published Hex project ID. Use List Projects to find it.')
});
const rowSchema = z.object({
  projectId: uuid,
  runId: uuid,
  runUrl: z.string().min(1),
  status: z.string().min(1),
  startTime: date.nullable(),
  endTime: date.nullable()
});
const outputSchema = rowSchema.extend({ status: terminal });
const eventSchema = outputSchema.extend({ eventId: z.string().min(1) });
const checkpoint = z.object({
  origin: z.string(),
  workspaceId: z.string().min(1),
  projectId: uuid,
  activatedAt: instant,
  seen: z.array(z.tuple([uuid, instant])).max(maxSeen),
  active: z
    .array(z.tuple([uuid, instant]))
    .max(maxSeen)
    .optional()
});

const connection = async (
  config: { baseUrl?: unknown },
  auth: { token: string; baseUrl?: string; workspaceId?: string }
) => {
  const origin = baseUrl(auth.baseUrl ?? config.baseUrl);
  const client = new Client({ token: auth.token, baseUrl: origin });
  const workspaceId = auth.workspaceId ?? (await client.getCurrentUser()).workspaceId;
  return { client, origin, workspaceId };
};

// https://learn.hex.tech/docs/api-integrations/api/reference#tag/Projects/operation/GetProjectRuns
// https://learn.hex.tech/docs/api-integrations/mcp-server
export const projectRunEvents = triggerGroup(spec, {
  key: 'project_runs',
  name: 'Project Runs',
  description: 'Watch final run states for a selected published Hex project.',
  selectionSchema,
  eventSchema
})
  .routingMatchers(async ({ config, auth }) => {
    const { workspaceId, origin } = await connection(config, auth);
    return [{ workspaceId, origin }];
  })
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { projectId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a published Hex project.'
      );
      const { client, origin, workspaceId } = await connection(ctx.config, ctx.auth);
      const previous =
        ctx.input.state == null
          ? null
          : parseWithServiceError(checkpoint, ctx.input.state, 'Invalid Hex run checkpoint.');
      if (
        previous &&
        (previous.projectId !== projectId ||
          previous.origin !== origin ||
          previous.workspaceId !== workspaceId)
      )
        throw createApiServiceError('The Hex run checkpoint belongs to a different project.');

      const now = Date.now();
      const activatedAt = previous?.activatedAt ?? now;
      const cutoff = Math.max(activatedAt, now - windowMs);
      const seen = new Map(previous?.seen.filter(([, observedAt]) => observedAt >= cutoff));
      const active = new Map(
        previous?.active?.filter(([, observedAt]) => observedAt >= cutoff)
      );
      const batch = new Set<string>();
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let offset = 0;
      for (let page = 0; page < pageLimit; page++) {
        const { runs, nextPage } = await client.getProjectRuns(projectId, {
          limit: pageSize,
          offset,
          runTriggerFilter: 'ALL'
        });
        const rows = parseWithServiceError(
          rowSchema.array().max(pageSize),
          runs,
          'Invalid Hex project run page.'
        );
        if (rows.some(run => run.projectId !== projectId))
          throw createApiServiceError('Hex returned runs for a different project.');
        if (nextPage && rows.every(run => batch.has(run.runId)))
          throw createApiServiceError('Hex project run pagination did not advance.');
        for (const run of rows) {
          if (batch.has(run.runId)) continue;
          batch.add(run.runId);
          const status = terminal.safeParse(run.status);
          if (seen.has(run.runId)) continue;
          if (!status.success) {
            if (activeStatus.safeParse(run.status).success) active.set(run.runId, now);
            continue;
          }
          const wasActive = active.delete(run.runId);
          if (!previous) continue;
          // A terminal row already observed as active proves a transition even
          // if the provider does not publish an end time for it.
          const timestamp = run.endTime
            ? Date.parse(run.endTime)
            : wasActive
              ? now
              : run.startTime
                ? Date.parse(run.startTime)
                : undefined;
          if (
            timestamp === undefined ||
            timestamp <= activatedAt ||
            timestamp < cutoff ||
            timestamp > now
          )
            continue;
          const eventId = JSON.stringify([origin, workspaceId, projectId, run.runId]);
          seen.set(run.runId, timestamp);
          events.push({
            idempotencyKey: eventId,
            payload: { ...run, eventId, status: status.data }
          });
        }
        if (!nextPage) break;
        if (page === pageLimit - 1) ctx.warn('hex_project_run_page_limit');
        offset += rows.length;
      }
      if (seen.size > maxSeen)
        throw createApiServiceError(
          'The Hex run checkpoint exceeds 2,500 recent completions.'
        );
      if (active.size > maxSeen) ctx.warn('hex_project_run_active_limit');
      const retainedActive = [...active]
        .sort(([a, first], [b, second]) => second - first || a.localeCompare(b))
        .slice(0, maxSeen);
      return {
        events,
        updatedState: {
          origin,
          workspaceId,
          projectId,
          activatedAt,
          seen: [...seen],
          active: retainedActive
        }
      };
    }
  })
  .build();

export const projectRunFinished = SlateTrigger.create(spec, {
  key: 'project_run_finished',
  name: 'Project Run Finished',
  description: 'Runs when a Hex project run is observed in a final state.'
})
  .triggerGroup(projectRunEvents)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['projectId', 'runId', 'status'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ({ input: { eventId, ...output } }) => ({
    type: 'project_run.finished',
    id: eventId,
    output
  }))
  .build();
