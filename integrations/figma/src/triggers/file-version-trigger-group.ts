import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { FigmaClient } from '../lib/client';
import { spec } from '../spec';

const fileKeySchema = z.string().regex(/^[A-Za-z0-9]{1,128}$/);
const checkedAtSchema = z.iso.datetime({ offset: true });
const eventSchema = z.object({
  fileKey: fileKeySchema,
  fileName: z.string(),
  versionId: z.string().min(1),
  previousVersionId: z.string().min(1),
  lastTouchedAt: checkedAtSchema,
  fileUrl: z.url()
});

const checkpointSchema = z.object({
  fileKey: fileKeySchema,
  versionId: z.string().min(1),
  lastTouchedAt: checkedAtSchema
});

const fileMetadataSchema = z.object({
  file: z.object({
    name: z.string(),
    version: z.string().min(1),
    last_touched_at: checkedAtSchema,
    url: z.url().optional()
  })
});

const eventId = ({
  fileKey,
  versionId
}: Pick<z.infer<typeof eventSchema>, 'fileKey' | 'versionId'>) =>
  JSON.stringify([fileKey, versionId]);

export const fileVersionEvents = triggerGroup(spec, {
  key: 'file_version_events',
  name: 'File Version Events',
  description: 'Watch the latest saved version of one Figma file or branch.',
  selectionSchema: z.object({
    fileKey: fileKeySchema
      .describe(
        'The file or branch key from the Figma URL. Use List Project Files to find it by name.'
      )
      .meta({ title: 'File key' })
  }),
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const fileKey = fileKeySchema.safeParse(ctx.input.selection?.fileKey);
      if (!fileKey.success) throw createApiServiceError('Select a Figma file or branch key.');
      const previous =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              checkpointSchema,
              ctx.input.state,
              'Invalid Figma file checkpoint.'
            );
      const client = new FigmaClient(ctx.auth.token, ctx.auth.authType);
      const { file } = parseWithServiceError(
        fileMetadataSchema,
        await client.getFileMetadata(fileKey.data),
        'Figma returned invalid file version metadata.'
      );
      const next = {
        fileKey: fileKey.data,
        versionId: file.version,
        lastTouchedAt: file.last_touched_at
      };
      if (!previous || previous.fileKey !== next.fileKey) {
        return { events: [], updatedState: next };
      }
      if (Date.parse(next.lastTouchedAt) < Date.parse(previous.lastTouchedAt)) {
        return { events: [] };
      }
      if (previous.versionId === next.versionId) return { events: [], updatedState: next };

      return {
        events: [
          {
            idempotencyKey: eventId(next),
            payload: {
              ...next,
              previousVersionId: previous.versionId,
              fileName: file.name,
              fileUrl: file.url ?? `https://www.figma.com/file/${next.fileKey}`
            }
          }
        ],
        updatedState: next
      };
    }
  })
  .routingMatchers(async ctx => {
    const client = new FigmaClient(ctx.auth.token, ctx.auth.authType);
    const { id } = parseWithServiceError(
      z.object({ id: z.string().min(1) }),
      await client.getMe(),
      'Figma returned an invalid user identity.'
    );
    return [{ userId: id }];
  })
  .build();

export const fileVersionChanged = SlateTrigger.create(spec, {
  key: 'file_version_changed',
  name: 'File Version Changed',
  description: 'Reports when a selected file or branch shows a different saved version.'
})
  .triggerGroup(fileVersionEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['fileKey', 'versionId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ctx => ({
    type: 'file.version_changed',
    id: eventId(ctx.input),
    output: ctx.input
  }))
  .build();
