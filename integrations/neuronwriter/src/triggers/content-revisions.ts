import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { NeuronWriterClient } from '../lib/client';
import { spec } from '../spec';

const queryId = z.string().trim().min(1).max(128);
const revisionType = z.enum(['manual', 'autosave']);
const revisionTime = z.iso.datetime({ offset: true });
const selectionSchema = z.object({
  queryId: queryId.describe('The NEURONwriter query ID returned by List Queries.'),
  includeAutosaves: z
    .boolean()
    .optional()
    .describe('Also watch autosaves. Defaults to manual saves only.')
});
const checkpoint = z.object({
  queryId,
  includeAutosaves: z.boolean(),
  revisionAt: revisionTime
});
const revision = z.object({ created: revisionTime, type: revisionType, title: z.string() });
const eventSchema = z.object({
  queryId,
  revisionAt: revisionTime,
  revisionType,
  title: z.string()
});
const eventId = (event: z.infer<typeof eventSchema>) =>
  JSON.stringify([event.queryId, Date.parse(event.revisionAt), event.revisionType]);

export const contentRevisions = triggerGroup(spec, {
  key: 'content_revisions',
  name: 'Content Revisions',
  eventSchema,
  selectionSchema
})
  .routingMatchers(async ({ auth }) => [
    { credentialScope: createHash('sha256').update(auth.token).digest('base64url') }
  ])
  .polling({
    intervalSeconds: 900,
    async pollEvents({ auth, input }) {
      const { queryId, includeAutosaves = false } = parseWithServiceError(
        selectionSchema,
        input.selection,
        'Select a NEURONwriter query.'
      );
      const saved = parseWithServiceError(
        checkpoint.nullish(),
        input.state,
        'The NEURONwriter revision checkpoint is invalid.'
      );
      if (
        saved &&
        (saved.queryId !== queryId || saved.includeAutosaves !== includeAutosaves)
      ) {
        throw createApiServiceError(
          'The saved revision checkpoint belongs to a different query or revision setting.'
        );
      }

      const current = parseWithServiceError(
        revision,
        await new NeuronWriterClient(auth.token).getContentRevision(queryId, includeAutosaves),
        'NEURONwriter returned invalid content revision metadata.'
      );
      if (!includeAutosaves && current.type !== 'manual') {
        throw createApiServiceError(
          'NEURONwriter returned an autosave when only manual revisions were requested.'
        );
      }
      if (saved && Date.parse(current.created) <= Date.parse(saved.revisionAt)) {
        return { events: [] };
      }
      const payload = {
        queryId,
        revisionAt: current.created,
        revisionType: current.type,
        title: current.title
      };
      return {
        events: saved ? [{ payload, idempotencyKey: eventId(payload) }] : [],
        updatedState: { queryId, includeAutosaves, revisionAt: current.created }
      };
    }
  })
  .build();

export const contentRevisionSaved = SlateTrigger.create(spec, {
  key: 'content_revision_saved',
  name: 'Content Revision Saved'
})
  .triggerGroup(contentRevisions)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['queryId', 'revisionType'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ({ input }) => ({
    type: 'content.revision_saved',
    id: eventId(input),
    output: input
  }))
  .build();
