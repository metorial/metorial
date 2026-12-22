import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { makeClient } from '../lib/helpers';
import { spec } from '../spec';

const maxFiles = 250;
const uuid = z.uuid();
const date = z.iso.datetime({ offset: true });
const revision = z.number().int().nonnegative();
const selectionSchema = z.object({
  projectId: uuid.describe('Project ID. Use list_projects to find projects you can access.')
});
const fileSchema = z.object({
  id: uuid,
  projectId: uuid,
  name: z.string().max(512),
  createdAt: date,
  modifiedAt: date,
  revn: revision,
  vern: revision.optional()
});
const snapshotSchema = z.array(fileSchema).max(maxFiles);
const checkpointSchema = z.object({
  instanceUrl: z.string().min(1),
  projectId: uuid,
  versions: z.array(z.tuple([uuid, date, revision, revision.nullable()])).max(maxFiles)
});
const outputSchema = z.object({
  fileId: uuid,
  projectId: uuid,
  name: fileSchema.shape.name,
  createdAt: date,
  modifiedAt: date,
  revision,
  version: revision.optional()
});
const eventSchema = outputSchema.extend({ kind: z.enum(['file.added', 'file.updated']) });
type FileEvent = z.infer<typeof eventSchema>;
const eventId = (event: FileEvent) =>
  JSON.stringify(
    event.kind === 'file.added'
      ? [event.kind, event.projectId, event.fileId, event.createdAt]
      : [
          event.kind,
          event.projectId,
          event.fileId,
          event.modifiedAt,
          event.revision,
          event.version
        ]
  );

export const projectFileEvents = triggerGroup(spec, {
  key: 'project_files',
  name: 'Penpot Project Files',
  selectionSchema,
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { projectId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a valid Penpot project ID.'
      );
      const client = makeClient(ctx);
      const instanceUrl = client.instanceUrl;
      const state =
        ctx.input.state === null
          ? null
          : parseWithServiceError(
              checkpointSchema,
              ctx.input.state,
              'The saved Penpot project checkpoint is invalid.'
            );
      if (state && (state.instanceUrl !== instanceUrl || state.projectId !== projectId)) {
        throw createApiServiceError(
          'The saved Penpot file checkpoint belongs to a different project or instance.'
        );
      }

      const files = parseWithServiceError(
        snapshotSchema,
        await client.getProjectFileSnapshot(projectId),
        `Penpot did not return a valid project snapshot within the ${maxFiles}-file limit.`
      );
      const previous = new Map(state?.versions.map(row => [row[0], row] as const));
      const versions: z.infer<typeof checkpointSchema>['versions'] = [];
      const events: { payload: FileEvent; idempotencyKey: string }[] = [];
      const listed = new Set<string>();
      for (const file of files) {
        if (file.projectId !== projectId || listed.has(file.id)) {
          throw createApiServiceError('Penpot returned inconsistent project file identities.');
        }
        listed.add(file.id);
        const old = previous.get(file.id);
        const next = [file.id, file.modifiedAt, file.revn, file.vern ?? null] as const;
        versions.push([...next]);
        if (
          !state ||
          (old && old[1] === next[1] && old[2] === next[2] && old[3] === next[3])
        ) {
          continue;
        }
        const payload: FileEvent = {
          kind: old ? 'file.updated' : 'file.added',
          fileId: file.id,
          projectId,
          name: file.name,
          createdAt: file.createdAt,
          modifiedAt: file.modifiedAt,
          revision: file.revn,
          version: file.vern
        };
        events.push({ payload, idempotencyKey: eventId(payload) });
      }
      return { events, updatedState: { instanceUrl, projectId, versions } };
    }
  })
  .routingMatchers(async ctx => {
    const client = makeClient(ctx);
    const profile = parseWithServiceError(
      z.object({ id: uuid }),
      await client.getProfile(),
      'Penpot did not return a valid profile identity.'
    );
    return [{ instanceUrl: client.instanceUrl, profileId: profile.id }];
  })
  .build();

const fileTrigger = (
  kind: FileEvent['kind'],
  key: string,
  name: string,
  description: string
) => {
  const inputSchema = eventSchema.extend({ kind: z.literal(kind) });
  return SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(projectFileEvents)
    .input(inputSchema)
    .output(outputSchema)
    .eventAttributes(['projectId', 'fileId'])
    .matches(payload => inputSchema.safeParse(payload).success)
    .map(async ({ input: { kind: type, ...output } }) => ({
      type,
      id: eventId({ kind: type, ...output }),
      output
    }))
    .build();
};

export const fileAdded = fileTrigger(
  'file.added',
  'file_added',
  'File Added to Project',
  'Detect a file that has appeared in the selected project, including newly created, moved, or restored files.'
);
export const fileUpdated = fileTrigger(
  'file.updated',
  'file_updated',
  'File Updated in Project',
  'Detect a change to the revision or modification time of a file already observed in the selected project.'
);
