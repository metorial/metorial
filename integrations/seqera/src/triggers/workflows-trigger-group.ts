import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { SeqeraClient } from '../lib/client';
import { spec } from '../spec';

const terminal = z.enum(['SUCCEEDED', 'FAILED', 'CANCELLED']);
const kind = z.enum([
  'workflow.submitted',
  'workflow.succeeded',
  'workflow.failed',
  'workflow.cancelled'
]);
const instant = z.iso.datetime({ offset: true });
const workspaceId = z.string().regex(/^[1-9]\d*$/);
const outputSchema = z.object({
  workflowId: z.string().min(1),
  workspaceId: workspaceId.nullable(),
  runName: z.string().nullish(),
  projectName: z.string().nullish(),
  status: z.string().min(1),
  occurredAt: instant,
  submittedAt: instant.nullish(),
  completedAt: instant.nullish()
});
const eventSchema = outputSchema.extend({ kind });
const rowSchema = z.object({
  workspaceId: z.number().int().nonnegative().nullish(),
  workflow: z.object({
    id: outputSchema.shape.workflowId,
    status: outputSchema.shape.status.nullish(),
    runName: outputSchema.shape.runName,
    projectName: outputSchema.shape.projectName,
    submit: outputSchema.shape.submittedAt,
    complete: outputSchema.shape.completedAt,
    lastUpdated: instant.nullish()
  })
});
const pageSchema = z.object({
  workflows: z.array(rowSchema),
  hasMore: z.boolean().optional(),
  totalSize: z.number().int().min(-1).optional()
});
const timestamp = z.number().int().min(0).max(8_640_000_000_000_000);
const scanSchema = z.object({
  until: timestamp,
  offset: z.number().int().nonnegative(),
  lastId: z.string().min(1).optional(),
  total: z.number().int().nonnegative().optional()
});
const stateSchema = z.object({
  version: z.literal(1),
  sourceId: z.string(),
  from: timestamp,
  activatedAt: timestamp.optional(),
  seen: z.array(z.tuple([z.string().min(1), timestamp])).optional(),
  scan: scanSchema.optional()
});
const delay = 120_000;
const retention = 7 * 86_400_000;
const maxWindow = 3_600_000;
const pageSize = 100;
const maxPages = 20;
const defaultUrl = 'https://api.cloud.seqera.io';
const iso = (value: number) => new Date(value).toISOString();
const eventId = (event: z.infer<typeof eventSchema>) =>
  JSON.stringify([event.workspaceId, event.workflowId, event.kind]);
const pollError = (message: string) =>
  createApiServiceError(message, { reason: 'seqera_workflow_poll_failed' });
const terminalKinds = {
  SUCCEEDED: 'workflow.succeeded',
  FAILED: 'workflow.failed',
  CANCELLED: 'workflow.cancelled'
} as const;

export const workflowEvents = triggerGroup(spec, {
  key: 'workflow_events',
  name: 'Workflow Run Events',
  eventSchema
})
  .routingMatchers(async ({ auth, config }) => [
    {
      baseUrl: auth.baseUrl ?? defaultUrl,
      workspaceId: config.workspaceId ?? 'personal',
      credentialId: createHash('sha256').update(auth.token).digest('hex')
    }
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ({ auth, config, input }) => {
      const workspace = config.workspaceId
        ? parseWithServiceError(
            workspaceId,
            config.workspaceId,
            'Invalid Seqera workspace ID.'
          )
        : null;
      const baseUrl = auth.baseUrl ?? defaultUrl;
      const sourceId = createHash('sha256')
        .update(JSON.stringify([baseUrl, workspace]))
        .digest('hex');
      const observedAt = Date.now();
      if (input.state == null) {
        return {
          events: [],
          updatedState: { version: 1, sourceId, from: observedAt, activatedAt: observedAt }
        };
      }
      const saved = parseWithServiceError(
        stateSchema,
        input.state,
        'Invalid Seqera workflow checkpoint.'
      );
      if (saved.sourceId !== sourceId)
        throw pollError('The Seqera checkpoint is for a different workspace or API.');
      const { from } = saved;
      const activatedAt = saved.activatedAt ?? from;
      const until = saved.scan?.until ?? Math.min(observedAt - delay, from + maxWindow);
      if (until <= from) return { events: [] };
      // The API dates filter by submission, not completion. Include older runs and
      // remember terminal events already observed independently of the cursor.
      const search = `after:${iso(Math.max(0, from - retention - 1))} before:${iso(until)}`;
      const api = new SeqeraClient({
        token: auth.token,
        baseUrl,
        workspaceId: workspace ?? undefined
      });
      const rows = new Set<string>();
      const events = new Map<string, z.infer<typeof eventSchema>>();
      const seen = new Map(saved.seen);
      let offset = saved.scan?.offset ?? 0;
      let lastId = saved.scan?.lastId;
      let total = saved.scan?.total;
      if (offset > 0 && !lastId) throw pollError('Invalid Seqera workflow continuation.');
      const restartScan = () => ({
        events: [],
        updatedState: { ...saved, activatedAt, scan: { until, offset: 0 } }
      });
      const fetchPage = async (offset: number, max: number) => {
        const result = parseWithServiceError(
          pageSchema,
          await api.listWorkflowEventsPage({ search, max, offset }),
          'Seqera returned an invalid workflow page.'
        );
        for (const row of result.workflows) {
          if (workspace && row.workspaceId != null && String(row.workspaceId) !== workspace)
            throw pollError('Seqera returned a workflow from a different workspace.');
        }
        return {
          ...result,
          total:
            result.totalSize != null && result.totalSize >= 0 ? result.totalSize : undefined
        };
      };
      // Check the previous boundary before trusting an offset across polls.
      if (offset > 0 && lastId) {
        const anchor = await fetchPage(offset - 1, 1);
        if (
          anchor.workflows[0]?.workflow.id !== lastId ||
          (total != null && anchor.total != null && total !== anchor.total)
        )
          return restartScan();
        rows.add(lastId);
      }
      for (let page = offset > 0 ? 1 : 0; page < maxPages; page++) {
        const result = await fetchPage(offset, pageSize);
        if (total != null && result.total != null && total !== result.total)
          return restartScan();
        total ??= result.total;
        for (const row of result.workflows) {
          const workflow = row.workflow;
          if (rows.has(workflow.id))
            throw pollError('Seqera repeated a workflow during pagination.');
          rows.add(workflow.id);
          lastId = workflow.id;
          const submittedAt = workflow.submit ? Date.parse(workflow.submit) : undefined;
          const emit = (type: z.infer<typeof kind>, occurredAt: string, baseline = false) => {
            const payload = {
              kind: type,
              workflowId: workflow.id,
              workspaceId: row.workspaceId ? String(row.workspaceId) : workspace,
              runName: workflow.runName,
              projectName: workflow.projectName,
              status: workflow.status ?? 'UNKNOWN',
              occurredAt,
              submittedAt: workflow.submit,
              completedAt: workflow.complete
            };
            const key = eventId(payload);
            if (seen.has(key)) return;
            seen.set(key, submittedAt ?? observedAt);
            if (!baseline) events.set(key, payload);
          };
          if (
            workflow.submit &&
            submittedAt != null &&
            submittedAt >= from &&
            submittedAt < until
          ) {
            emit('workflow.submitted', workflow.submit);
          }
          const status = terminal.safeParse(workflow.status);
          if (status.success) {
            if (submittedAt != null && submittedAt < from - retention) continue;
            const completedAt = workflow.complete ? Date.parse(workflow.complete) : undefined;
            if (completedAt != null && completedAt >= until) continue;
            const baseline =
              completedAt != null
                ? completedAt < activatedAt
                : workflow.lastUpdated
                  ? Date.parse(workflow.lastUpdated) < activatedAt
                  : from === activatedAt && (submittedAt == null || submittedAt < activatedAt);
            emit(terminalKinds[status.data], workflow.complete ?? iso(observedAt), baseline);
          }
        }
        offset += result.workflows.length;
        const more =
          result.hasMore ??
          (total != null ? offset < total : result.workflows.length === pageSize);
        if (!more) {
          if (total != null && total !== offset) {
            throw pollError('Seqera workflow counts changed during pagination.');
          }
          return resultBatch(until);
        }
        if (result.workflows.length === 0)
          throw pollError('Seqera workflow pagination did not advance.');
      }
      return resultBatch(from, { until, offset, lastId, total });

      function resultBatch(from: number, scan?: z.infer<typeof scanSchema>) {
        return {
          events: [...events.values()]
            .sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt))
            .map(payload => ({ payload, idempotencyKey: eventId(payload) })),
          updatedState: {
            version: 1,
            sourceId,
            from,
            activatedAt,
            seen: [...seen].filter(([, time]) => time >= from - retention),
            ...(scan ? { scan } : {})
          }
        };
      }
    }
  })
  .build();

function workflowTrigger(
  key: string,
  name: string,
  event: z.infer<typeof kind>,
  description: string
) {
  const inputSchema = eventSchema.extend({ kind: z.literal(event) });
  return SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(workflowEvents)
    .input(inputSchema)
    .output(outputSchema)
    .eventAttributes(['workflowId', 'workspaceId', 'status'])
    .matches(payload => inputSchema.safeParse(payload).success)
    .map(async ({ input: { kind, ...output } }) => ({
      type: kind,
      id: eventId({ kind, ...output }),
      output
    }))
    .build();
}

export const workflowSubmitted = workflowTrigger(
  'workflow_submitted',
  'Workflow Submitted',
  'workflow.submitted',
  'Occurs when a new workflow run is submitted in Seqera.'
);
export const workflowSucceeded = workflowTrigger(
  'workflow_succeeded',
  'Workflow Succeeded',
  'workflow.succeeded',
  'Occurs when a Seqera workflow run completes successfully.'
);
export const workflowFailed = workflowTrigger(
  'workflow_failed',
  'Workflow Failed',
  'workflow.failed',
  'Occurs when a Seqera workflow run fails.'
);
export const workflowCancelled = workflowTrigger(
  'workflow_cancelled',
  'Workflow Cancelled',
  'workflow.cancelled',
  'Occurs when a Seqera workflow run is cancelled.'
);
