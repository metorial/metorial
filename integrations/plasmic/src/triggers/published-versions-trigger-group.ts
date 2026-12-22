import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { ProjectClient, projectIdPattern } from '../lib/client';
import { spec } from '../spec';

const maxVersions = 500;
const projectIdSchema = z.string().regex(projectIdPattern);
const name = z.string().max(512);
const version = z.string().min(1).max(128);
const timestamp = z.iso.datetime({ offset: true });
const releaseSchema = z.object({ version, createdAt: timestamp });
const snapshotSchema = z.object({
  id: projectIdSchema,
  name,
  publishedVersions: z.array(releaseSchema)
});
const checkpointSchema = z.object({
  projectId: projectIdSchema,
  versions: z.array(releaseSchema).max(maxVersions)
});
const outputSchema = z.object({
  projectId: projectIdSchema,
  projectName: name,
  version,
  publishedAt: timestamp
});
const eventSchema = outputSchema.extend({ kind: z.literal('project.version_published') });
const releaseKey = (release: z.infer<typeof releaseSchema>) =>
  JSON.stringify([release.version, release.createdAt]);
const eventId = (event: z.infer<typeof outputSchema>) =>
  JSON.stringify([event.projectId, event.version, event.publishedAt]);

export const publishedVersionEvents = triggerGroup(spec, {
  key: 'published_versions',
  name: 'Plasmic Published Versions',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      if (!ctx.auth.projectId || (!ctx.auth.projectToken && !ctx.auth.projectSecretToken)) {
        return { events: [] }; // CMS-only connections do not have a project to observe.
      }
      const projectId = parseWithServiceError(
        projectIdSchema,
        ctx.auth.projectId,
        'Connect a valid Plasmic project ID to observe published versions.'
      );
      const state =
        ctx.input.state === null
          ? null
          : parseWithServiceError(
              checkpointSchema,
              ctx.input.state,
              'The saved Plasmic release checkpoint is invalid.'
            );
      if (state && state.projectId !== projectId) {
        throw createApiServiceError(
          'The saved Plasmic release checkpoint belongs to a different project.'
        );
      }
      const client = new ProjectClient({
        projectId,
        projectToken: ctx.auth.projectToken,
        projectSecretToken: ctx.auth.projectSecretToken
      });
      const snapshot = parseWithServiceError(
        snapshotSchema,
        await client.getPublishedVersionSnapshot(),
        'Plasmic did not return a valid release snapshot.'
      );
      if (snapshot.id !== projectId) {
        throw createApiServiceError('Plasmic returned metadata for a different project.');
      }
      // Only the newest releases are compared, so a long history cannot stall polling.
      const versions = [
        ...new Map(snapshot.publishedVersions.map(item => [releaseKey(item), item])).values()
      ]
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
        .slice(0, maxVersions);
      const updatedState = { projectId, versions };
      if (!state) return { events: [], updatedState };

      const previouslySeen = new Set(state.versions.map(releaseKey));
      const events = versions
        .filter(item => !previouslySeen.has(releaseKey(item)))
        .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
        .map(item => {
          const payload = {
            kind: 'project.version_published' as const,
            projectId,
            projectName: snapshot.name,
            version: item.version,
            publishedAt: item.createdAt
          };
          return { payload, idempotencyKey: eventId(payload) };
        });
      return { events, updatedState };
    }
  })
  .routingMatchers(async ctx => {
    const project = projectIdSchema.safeParse(ctx.auth.projectId);
    return project.success && (ctx.auth.projectToken || ctx.auth.projectSecretToken)
      ? [{ projectId: project.data }]
      : [];
  })
  .build();

export const versionPublished = SlateTrigger.create(spec, {
  key: 'version_published',
  name: 'Project Version Published',
  description:
    'Detect a newly published version on the main branch of the connected Plasmic project.'
})
  .triggerGroup(publishedVersionEvents)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['projectId', 'version'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { kind, ...output } }) => ({ type: kind, id: eventId(output), output }))
  .build();
