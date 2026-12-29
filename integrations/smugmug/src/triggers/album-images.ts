import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const pageSize = 100;
const maxPages = 100;
const maxSeen = 20_000;
const selectionSchema = z.object({
  albumKey: z
    .string()
    .regex(/^[A-Za-z0-9]+$/)
    .describe('Key of the album to watch, found with search or browse_folder')
});
const outputSchema = z.object({
  albumKey: z.string().describe('Album key'),
  imageKey: z.string().describe('Image key'),
  fileName: z.string().optional().describe('Original filename'),
  title: z.string().optional().describe('Image title'),
  caption: z.string().optional().describe('Image caption'),
  webUri: z.string().optional().describe('Web URL'),
  uploadedAt: z.string().optional().describe('Upload time'),
  isVideo: z.boolean().optional().describe('Whether the item is a video')
});
const rowSchema = z.looseObject({
  ImageKey: z.string().min(1),
  FileName: z.string().nullish(),
  Title: z.string().nullish(),
  Caption: z.string().nullish(),
  WebUri: z.string().nullish(),
  DateTimeUploaded: z.string().nullish(),
  Date: z.string().nullish(),
  IsVideo: z.boolean().nullish()
});
const stateSchema = z.object({ albumKey: z.string(), seen: z.array(z.string()) });

export let albumImageEvents = triggerGroup(spec, {
  key: 'album_image_events',
  name: 'Album Image Events',
  description: 'Detects photos and videos added to a selected SmugMug album.',
  eventSchema: outputSchema,
  selectionSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let { albumKey } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a SmugMug album to watch.'
      );
      let state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved SmugMug album checkpoint is invalid.'
            );
      if (state && state.albumKey !== albumKey)
        throw createApiServiceError('The saved checkpoint belongs to a different album.');
      let client = new Client(ctx.auth);
      let known = new Set(state?.seen);
      let current = new Set<string>();
      let events: { payload: z.infer<typeof outputSchema>; idempotencyKey: string }[] = [];

      // Album order is user-defined, so every page has to be read.
      let start = 1;
      for (let page = 0; page < maxPages; page++) {
        let result = await client.getAlbumImages(albumKey, { start, count: pageSize });
        for (let item of result.items) {
          let row = rowSchema.safeParse(item);
          if (!row.success || current.has(row.data.ImageKey)) continue;
          let image = row.data;
          current.add(image.ImageKey);
          if (!state || known.has(image.ImageKey)) continue;
          events.push({
            idempotencyKey: `${albumKey}:${image.ImageKey}`,
            payload: {
              albumKey,
              imageKey: image.ImageKey,
              fileName: image.FileName ?? undefined,
              title: image.Title ?? undefined,
              caption: image.Caption ?? undefined,
              webUri: image.WebUri ?? undefined,
              uploadedAt: image.DateTimeUploaded ?? image.Date ?? undefined,
              isVideo: image.IsVideo ?? undefined
            }
          });
        }
        // SmugMug may clamp the count to an endpoint maximum, so advance by what it returned.
        start += result.items.length || pageSize;
        if (start > result.pages.total) {
          let gone = [...known].filter(key => !current.has(key));
          let seen = [...gone, ...current].slice(-maxSeen);
          return { events, updatedState: { albumKey, seen } };
        }
      }
      throw createApiServiceError('The SmugMug album is too large to watch.');
    }
  })
  .build();

export let albumImageAdded = SlateTrigger.create(spec, {
  key: 'album_image_added',
  name: 'New Album Image',
  description: 'Fires when a photo or video is added to the selected album.'
})
  .triggerGroup(albumImageEvents)
  .input(outputSchema)
  .output(outputSchema)
  .eventAttributes(['albumKey', 'imageKey'])
  .matches(payload => outputSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'album_image.added',
    id: `${input.albumKey}:${input.imageKey}`,
    output: input
  }))
  .build();
