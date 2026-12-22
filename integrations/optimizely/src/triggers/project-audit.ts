import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { ExperimentationClient } from '../lib/client';
import { spec } from '../spec';

const projectIdSchema = z.number().int().positive();
const selectionSchema = z.object({
  projectId: projectIdSchema.describe('Project ID from Manage Project (list).')
});
const maxWindowMs = 60 * 60_000;
const pageSize = 25;
const maxPages = 20;
const timeMs = z.number().int().nonnegative().max(253402300799999);
const checkpoint = selectionSchema
  .extend({
    through: timeMs,
    pending: z.object({ end: timeMs, nextPage: z.number().int().min(2) }).optional()
  })
  .refine(
    ({ through, pending }) =>
      !pending || (pending.end > through && pending.end - through <= maxWindowMs)
  );
const scalarId = z.union([projectIdSchema.transform(String), z.string().min(1)]);
const changeDetail = z.object({
  property: z.string(),
  description: z.string().optional(),
  before: z.json().optional(),
  after: z.json().optional()
});
const auditRow = z.object({
  project_id: projectIdSchema,
  id: scalarId,
  created: z.iso.datetime({ offset: true }),
  change_type: z.string().min(1),
  entity: z.object({ type: z.string().min(1), id: scalarId, name: z.string().nullish() }),
  summary: z.string().nullish(),
  changes: z.array(changeDetail).nullish()
});
const auditOutput = z.object({
  projectId: projectIdSchema,
  changeId: z.string(),
  changedAt: z.iso.datetime({ offset: true }),
  changeType: z.string(),
  entityType: z.string(),
  entityId: z.string(),
  entityName: z.string().nullable(),
  summary: z.string().nullable(),
  changes: z.array(changeDetail)
});
const toAuditOutput = (change: z.infer<typeof auditRow>) => ({
  projectId: change.project_id,
  changeId: change.id,
  changedAt: change.created,
  changeType: change.change_type,
  entityType: change.entity.type,
  entityId: change.entity.id,
  entityName: change.entity.name ?? null,
  summary: change.summary ?? null,
  changes: change.changes ?? []
});
const type = 'project.audit_change_recorded';
const id = (projectId: number, changeId: string) => JSON.stringify([projectId, changeId]);

export const projectAudit = triggerGroup(spec, {
  key: 'project_audit',
  name: 'Experimentation Project Audit',
  description: 'Watch recorded change history for a selected Experimentation project.',
  selectionSchema,
  eventSchema: auditOutput
})
  .routingMatchers(async ({ auth }) =>
    auth.experimentation ? [{ product: 'experimentation' }] : []
  )
  .polling({
    intervalSeconds: 900,
    async pollEvents({ auth, input }) {
      if (!auth.experimentation)
        throw createApiServiceError(
          'Connect Optimizely with Experimentation OAuth or a personal access token.'
        );
      const { projectId } = parseWithServiceError(
        selectionSchema,
        input.selection,
        'Select an Experimentation project.'
      );
      const now = Date.now();
      const saved =
        input.state == null
          ? null
          : parseWithServiceError(
              checkpoint,
              input.state,
              'Invalid Optimizely audit checkpoint.'
            );
      if (saved && saved.projectId !== projectId)
        throw createApiServiceError('The audit checkpoint belongs to a different project.');
      // Allow records to become visible to the audit API before checkpointing.
      const upper = now - 60_000;
      const client = new ExperimentationClient(auth.token);
      if (!saved) {
        const project = parseWithServiceError(
          z.object({ id: projectIdSchema }),
          await client.getProject(projectId),
          'Optimizely returned an invalid project.'
        );
        if (project.id !== projectId)
          throw createApiServiceError('Optimizely returned a different project.');
        return { events: [], updatedState: { projectId, through: now } };
      }
      const lower = saved.through;
      const end = saved.pending?.end ?? Math.min(upper, lower + maxWindowMs);
      if (end <= lower) return { events: [] };
      const window = {
        start_time: new Date(lower).toISOString(),
        end_time: new Date(end).toISOString()
      };
      const events = new Map<
        string,
        { payload: z.infer<typeof auditOutput>; idempotencyKey: string }
      >();
      let page = saved.pending?.nextPage ?? 1;
      const orderedEvents = () =>
        [...events.values()].sort(
          (left, right) =>
            Date.parse(left.payload.changedAt) - Date.parse(right.payload.changedAt)
        );
      for (let read = 0; read < maxPages; read++, page++) {
        const rows = parseWithServiceError(
          z.array(auditRow).max(pageSize),
          await client.listChangeHistory(projectId, { page, per_page: pageSize, ...window }),
          'Optimizely returned invalid project audit rows.'
        );
        for (const row of rows) {
          if (row.project_id !== projectId)
            throw createApiServiceError(
              'Optimizely returned audit history for a different project.'
            );
          const created = Date.parse(row.created);
          if (created < lower || created >= end) continue;
          const idempotencyKey = id(projectId, row.id);
          events.set(idempotencyKey, { idempotencyKey, payload: toAuditOutput(row) });
        }
        if (rows.length < pageSize)
          return {
            events: orderedEvents(),
            updatedState: { projectId, through: end }
          };
      }
      // A full last page does not tell us whether the window has more rows.
      // Commit this batch and the next page together, without closing the window.
      return {
        events: orderedEvents(),
        updatedState: { projectId, through: lower, pending: { end, nextPage: page } }
      };
    }
  })
  .build();

export const projectAuditChangeRecorded = SlateTrigger.create(spec, {
  key: 'project_audit_change_recorded',
  name: 'Project Audit Change Recorded',
  description: 'An entry appeared in the selected Experimentation project’s change history.'
})
  .triggerGroup(projectAudit)
  .input(auditOutput)
  .output(auditOutput)
  .eventAttributes(['projectId', 'entityType', 'entityId', 'changeType'])
  .matches(payload => auditOutput.safeParse(payload).success)
  .map(async ({ input }) => ({ type, id: id(input.projectId, input.changeId), output: input }))
  .build();
