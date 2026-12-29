import { createHash } from 'node:crypto';
import { createApiServiceError, parseWithServiceError, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const gid = z.string().regex(/^[1-9]\d{0,29}$/);
const selectionSchema = z.object({
  projectId: gid.describe('Project ID. Use List Projects to find an accessible project.')
});
const identity = z.object({ gid });
const getUserId = async (client: Client) =>
  parseWithServiceError(identity, await client.getMe(), 'Asana returned an invalid user.').gid;
const scopeSchema = z.object({ projectId: gid, workspaceId: gid, userId: gid });
const sync = z.string().min(1).max(2048);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const stateSchema = scopeSchema.extend({ sync, recent: z.array(digest).max(16) });
const resource = identity.extend({
  resource_type: z.string(),
  name: z.string().optional()
});
const change = z.object({
  field: z.string(),
  action: z.string(),
  new_value: z.unknown().optional(),
  added_value: z.unknown().optional(),
  removed_value: z.unknown().optional()
});
const eventPage = z.object({
  sync,
  has_more: z.boolean(),
  data: z
    .array(
      z.object({
        action: z.string(),
        resource,
        parent: resource.nullish(),
        user: identity.nullish(),
        created_at: z.string().datetime({ offset: true }),
        change: change.nullish()
      })
    )
    .max(100)
});
export const projectEventSchema = z.object({
  eventId: z.string(),
  projectId: gid,
  workspaceId: gid,
  taskId: gid,
  taskName: z.string().optional(),
  action: z.enum(['added', 'removed', 'changed']),
  actorId: gid.nullable(),
  occurredAt: z.string(),
  change: change.optional()
});
const fingerprint = (token: string) => createHash('sha256').update(token).digest('hex');

// https://developers.asana.com/docs/events
// https://developers.asana.com/reference/getevents
export const projectEvents = triggerGroup(spec, {
  key: 'project_events',
  name: 'Project Task Events',
  description: 'Watch task changes and project membership changes on a selected project.',
  selectionSchema,
  eventSchema: projectEventSchema
})
  .routingMatchers(async ctx => [
    { userId: await getUserId(new Client({ token: ctx.auth.token })) }
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let { projectId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select an Asana project.'
      );
      let client = new Client({ token: ctx.auth.token });
      let [userId, rawProject] = await Promise.all([
        getUserId(client),
        client.getProject(projectId)
      ]);
      let project = parseWithServiceError(
        identity.extend({ workspace: identity }),
        rawProject,
        'Asana returned invalid project identity.'
      );
      if (project.gid !== projectId)
        throw createApiServiceError('The selected Asana project did not match.');
      let scope = { projectId, workspaceId: project.workspace.gid, userId };
      let state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid saved Asana project checkpoint.'
            );
      if (
        !state ||
        state.userId !== userId ||
        state.projectId !== projectId ||
        state.workspaceId !== scope.workspaceId
      ) {
        let response = await client.getEvents(projectId);
        if (response.status !== 412)
          throw createApiServiceError('Asana did not initialize a project sync token.');
        let baseline = parseWithServiceError(
          z.object({ sync }),
          response.body,
          'Asana returned an invalid initial sync token.'
        );
        return { events: [], updatedState: { ...scope, sync: baseline.sync, recent: [] } };
      }

      // Commit one page per poll. Asana says earlier tokens may be invalid after advancing.
      let response = await client.getEvents(projectId, state.sync);
      if (response.status === 412) {
        let fresh = parseWithServiceError(
          z.object({ sync }),
          response.body,
          'Asana returned an invalid replacement sync token.'
        );
        ctx.warn({
          reason: 'asana_sync_token_expired',
          message:
            'Asana expired the project event token. Continuing from now. Events in the gap cannot be recovered.'
        });
        return { events: [], updatedState: { ...scope, sync: fresh.sync, recent: [] } };
      }
      let page = parseWithServiceError(
        eventPage,
        response.body,
        'Asana returned invalid project events.'
      );
      let current = fingerprint(state.sync);
      if (page.sync === state.sync && !page.has_more && page.data.length === 0)
        return { events: [] };
      let recent = [...state.recent, current].slice(-16);
      if (recent.includes(fingerprint(page.sync))) {
        throw createApiServiceError('Asana did not advance the project sync token.');
      }
      let events = page.data.flatMap((row, index) => {
        if (row.resource.resource_type !== 'task') return [];
        let action = projectEventSchema.shape.action.safeParse(row.action);
        if (!action.success) return [];
        if (action.data === 'changed') {
          if (!row.change)
            throw createApiServiceError('Asana returned a task change without field details.');
        } else if (row.parent?.resource_type !== 'project' || row.parent.gid !== projectId) {
          return [];
        }
        // Asana has no event ID. The input token identifies the replayable page;
        // the position distinguishes otherwise identical records, including time ties.
        let eventId = `${scope.workspaceId}:${projectId}:${current}:${index}`;
        return [
          {
            idempotencyKey: eventId,
            payload: {
              eventId,
              projectId,
              workspaceId: scope.workspaceId,
              taskId: row.resource.gid,
              taskName: row.resource.name,
              action: action.data,
              actorId: row.user?.gid ?? null,
              occurredAt: row.created_at,
              change: row.change ?? undefined
            }
          }
        ];
      });
      return { events, updatedState: { ...scope, sync: page.sync, recent } };
    }
  })
  .build();
