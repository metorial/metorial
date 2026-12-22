import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { NeedleClient } from '../lib/client';
import { spec } from '../spec';

const selectionSchema = z.object({
  collectionId: z
    .string()
    .min(1)
    .describe('ID of the collection to watch, from List Collections.')
});
const eventSchema = z.object({
  collectionId: z.string(),
  fileId: z.string(),
  name: z.string(),
  size: z.number().optional(),
  contentType: z.string().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional()
});
const stateSchema = z.object({ scope: z.string(), indexed: z.array(z.string()) });
const limit = 500;

export const collectionFiles = triggerGroup(spec, {
  key: 'collection_files',
  name: 'Collection Files',
  description: 'Watch a collection for files that finish indexing.',
  selectionSchema,
  eventSchema
})
  .routingMatchers(async ({ auth }) => [{ connection: seenEntryKey(auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { collectionId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a Needle collection to watch.'
      );
      const scope = seenEntryKey(JSON.stringify([ctx.auth.token, collectionId]));
      const saved = stateSchema.safeParse(ctx.input.state);
      const state = saved.success && saved.data.scope === scope ? saved.data : null;
      const client = new NeedleClient(ctx.auth.token);
      const files = new Map<
        string,
        Awaited<ReturnType<typeof client.listCollectionFiles>>[number]
      >();
      let complete = false;
      let offset = 0;
      for (let page = 0; page < 100 && !complete; page++) {
        const rows = await client.listCollectionFiles(collectionId, { offset, limit });
        const before = files.size;
        for (const file of rows) files.set(file.id, file);
        offset += rows.length;
        // A page may be shorter than requested, so only one with nothing new ends the list.
        complete = files.size === before;
      }
      if (!complete) ctx.warn('needle_collection_file_limit');

      const previous = new Set(state?.indexed);
      // Files that left the collection are forgotten only after a full read.
      const indexed = new Set(complete ? [] : previous);
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      for (const file of files.values()) {
        const key = seenEntryKey(file.id);
        if (previous.has(key)) indexed.add(key);
        if (file.status !== 'indexed') continue;
        indexed.add(key);
        if (!state || previous.has(key)) continue;
        events.push({
          idempotencyKey: `${collectionId}:${file.id}:indexed`,
          payload: {
            collectionId,
            fileId: file.id,
            name: file.name,
            size: file.size ?? undefined,
            contentType: file.content_type ?? file.type,
            createdAt: file.created_at ?? undefined,
            updatedAt: file.updated_at ?? undefined
          }
        });
      }
      return { events, updatedState: { scope, indexed: [...indexed] } };
    }
  })
  .build();

export const fileIndexed = SlateTrigger.create(spec, {
  key: 'file_indexed',
  name: 'File Indexed',
  description: 'A file in the collection finished indexing and is ready to search.'
})
  .triggerGroup(collectionFiles)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['collectionId', 'fileId', 'contentType'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ({ input }) => ({
    type: 'file.indexed',
    id: `${input.collectionId}:${input.fileId}:indexed`,
    output: input
  }))
  .build();
