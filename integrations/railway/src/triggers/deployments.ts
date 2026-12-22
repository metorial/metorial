import {
  assertNewPageToken,
  parseWithServiceError,
  SlateTrigger,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { railwayServiceError } from '../lib/errors';
import { spec } from '../spec';

const pageSize = 100;
const pageBudget = 5;
const maxSeen = 5000;
const overlapMs = 60 * 60_000;
const resourceId = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/);
const selectionSchema = z.object({
  projectId: resourceId.describe('Railway project ID.'),
  environmentId: resourceId.describe('Railway environment ID.'),
  serviceId: resourceId.describe('Railway service ID.')
});
const scopeSchema = selectionSchema.extend({ workspaceId: resourceId });
const output = scopeSchema.extend({
  deploymentId: resourceId,
  createdAt: z.iso.datetime({ offset: true })
});
const event = output.extend({ type: z.literal('deployment.created') });
const cursorSchema = z.string().min(1).max(2048);
const pageSchema = z.object({
  deployments: z
    .array(
      selectionSchema.extend({
        id: resourceId,
        createdAt: output.shape.createdAt
      })
    )
    .max(pageSize),
  nextCursor: cursorSchema.nullable()
});
const snapshot = z.object({
  cursor: cursorSchema,
  through: z.number().int().nonnegative(),
  recentCursors: z.array(cursorSchema).max(20)
});
const checkpoint = z
  .object({
    scope: scopeSchema,
    since: z.number().int().nonnegative(),
    through: z.number().int().nonnegative(),
    seen: z.array(seenEntrySchema).max(maxSeen),
    scan: snapshot.nullable()
  })
  .refine(
    value =>
      value.since <= value.through && (!value.scan || value.scan.through >= value.through)
  );
const key = (payload: z.infer<typeof event>) =>
  `railway:${payload.workspaceId}:${payload.projectId}:${payload.deploymentId}:created`;
const page = async (
  client: Client,
  selection: z.infer<typeof selectionSchema>,
  cursor?: string
) =>
  parseWithServiceError(
    pageSchema,
    await client.listDeployments({ ...selection, includeDeleted: true }, pageSize, cursor),
    'Railway returned an invalid deployment page.'
  );
const matchesSelection = (
  a: z.infer<typeof selectionSchema>,
  b: z.infer<typeof selectionSchema>
) =>
  a.projectId === b.projectId &&
  a.serviceId === b.serviceId &&
  a.environmentId === b.environmentId;

export const deploymentEvents = triggerGroup(spec, {
  key: 'deployment_events',
  name: 'Deployment Events',
  description: 'Watch new deployments of a selected Railway service and environment.',
  selectionSchema,
  eventSchema: event
})
  .routingMatchers(async ctx => {
    const client = new Client(ctx.auth);
    if (client.usesProjectToken) {
      const token = await client.getProjectToken();
      const scope = parseWithServiceError(
        selectionSchema.pick({ projectId: true, environmentId: true }),
        token,
        'Railway did not identify the project token scope.'
      );
      return [scope];
    }
    const raw =
      ctx.auth.tokenHeader === 'authorization'
        ? await client.getApiTokenWorkspaces()
        : (await client.getMe()).workspaces;
    return parseWithServiceError(
      z.array(z.object({ id: resourceId })),
      raw,
      'Railway returned an invalid workspace list.'
    ).map(({ id }) => ({ workspaceId: id }));
  })
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const selection = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Choose a Railway project, service, and environment.'
      );
      const client = new Client(ctx.auth);
      let workspaceId: string;
      if (client.usesProjectToken) {
        const token = await client.getProjectToken();
        if (
          token?.projectId !== selection.projectId ||
          token.environmentId !== selection.environmentId
        )
          throw railwayServiceError(
            'The Railway project token cannot access the selected project and environment.'
          );
        workspaceId = parseWithServiceError(
          resourceId,
          token.project?.workspaceId,
          'The Railway project token did not identify its workspace.'
        );
      } else {
        const project = await client.getProject(selection.projectId);
        if (project?.id !== selection.projectId)
          throw railwayServiceError(
            'The Railway project does not match the selected project.'
          );
        workspaceId = parseWithServiceError(
          resourceId,
          project.workspaceId,
          'Railway did not identify the selected project workspace.'
        );
      }

      const scope = { ...selection, workspaceId };
      const previous =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'The Railway deployment checkpoint is invalid.'
            );
      if (
        previous &&
        (!matchesSelection(scope, previous.scope) ||
          workspaceId !== previous.scope.workspaceId)
      )
        throw railwayServiceError(
          'The Railway deployment checkpoint belongs to a different resource.'
        );

      const now = Date.now();
      if (!previous) {
        const initial = await page(client, selection);
        if (initial.deployments.some(item => !matchesSelection(item, selection)))
          throw railwayServiceError(
            'Railway returned a deployment outside the selected service and environment.'
          );
        return {
          events: [],
          updatedState: { scope, since: now, through: now, seen: [], scan: null }
        };
      }
      if (now < previous.through || (previous.scan && now < previous.scan.through))
        return { events: [] };
      const through = previous.scan?.through ?? now;
      const floor = Math.max(previous.since, previous.through - overlapMs);
      let cursor = previous.scan?.cursor;
      const seenCursors = new Set(previous.scan?.recentCursors);
      const seen = new Map(previous.seen.map(entry => [entry.key, entry.at]));
      const events: { payload: z.infer<typeof event>; idempotencyKey: string }[] = [];
      for (let count = 0; count < pageBudget; count++) {
        const result = await page(client, selection, cursor);
        for (const deployment of result.deployments) {
          if (!matchesSelection(deployment, selection))
            throw railwayServiceError(
              'Railway returned a deployment outside the selected service and environment.'
            );
          const at = Date.parse(deployment.createdAt);
          if (at <= previous.since || at < floor || at > through) continue;
          const payload = {
            ...scope,
            type: 'deployment.created' as const,
            deploymentId: deployment.id,
            createdAt: deployment.createdAt
          };
          const idempotencyKey = key(payload);
          if (seen.has(idempotencyKey)) continue;
          seen.set(idempotencyKey, at);
          events.push({ payload, idempotencyKey });
        }
        cursor = result.nextCursor ?? undefined;
        if (!cursor) break;
        assertNewPageToken(seenCursors, cursor, () =>
          railwayServiceError('Railway repeated a deployment page cursor.')
        );
      }
      // Scan to the end rather than using an undocumented ordering as a cutoff.
      // Keep the old watermark whenever there are unread pages.
      const retainSince = (cursor ? previous.through : through) - overlapMs;
      const recent = [...seen].filter(([, at]) => at >= retainSince);
      if (recent.length > maxSeen)
        throw railwayServiceError(
          'The Railway deployment checkpoint exceeded its size limit.'
        );
      return {
        events,
        updatedState: {
          scope,
          since: previous.since,
          through: cursor ? previous.through : through,
          seen: recent.map(([key, at]) => ({ key, at })),
          scan: cursor ? { cursor, through, recentCursors: [...seenCursors].slice(-20) } : null
        }
      };
    }
  })
  .build();

export const deploymentCreated = SlateTrigger.create(spec, {
  key: 'deployment_created',
  name: 'Deployment Created'
})
  .triggerGroup(deploymentEvents)
  .input(event)
  .output(output)
  .eventAttributes(['workspaceId', 'projectId', 'serviceId', 'environmentId'])
  .matches(payload => event.safeParse(payload).success)
  .map(async ctx => {
    const { type, ...fields } = ctx.input;
    return { type, id: key(ctx.input), output: fields };
  })
  .build();
