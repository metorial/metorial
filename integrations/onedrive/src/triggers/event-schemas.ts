import { z } from 'zod';

let id = z.string().min(1).max(512);

export let deltaItemSchema = z.object({
  id,
  name: z.string().nullish(),
  webUrl: z.string().nullish(),
  eTag: z.string().nullish(),
  lastModifiedDateTime: z.iso.datetime({ offset: true }).nullish(),
  parentReference: z.object({ id: id.nullish() }).nullish(),
  file: z.object({ mimeType: z.string().nullish() }).nullish(),
  folder: z.object({}).nullish(),
  root: z.object({}).nullish(),
  deleted: z.object({}).nullish()
});

export let driveItemOutputSchema = z.object({
  driveId: id,
  itemId: id,
  kind: z.enum(['file', 'folder', 'unknown']),
  parentId: id.optional(),
  name: z.string().optional(),
  webUrl: z.string().optional(),
  lastModifiedDateTime: z.iso.datetime({ offset: true }).optional(),
  eTag: z.string().optional(),
  mimeType: z.string().optional()
});

export let driveItemEventSchema = z.object({
  type: z.enum(['drive_item.changed', 'drive_item.deleted']),
  eventId: z.string().min(1),
  item: driveItemOutputSchema
});
