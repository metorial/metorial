import { z } from 'zod';

let guidPattern = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
let guid = z.string().regex(new RegExp(`^${guidPattern}$`, 'i'));
let siteId = z
  .string()
  .max(330)
  .regex(new RegExp(`^[a-z0-9.-]+,${guidPattern},${guidPattern}$`, 'i'));

export let listSelectionSchema = z.object({
  siteId: siteId.describe('Graph site ID. Search using List Sites or select the root site.'),
  listId: guid.describe('List ID. Use Manage List with the list action to find it.')
});

export let listItemOutputSchema = z.object({
  ...listSelectionSchema.shape,
  itemId: z.string().min(1).max(256),
  title: z.string().optional(),
  webUrl: z.string().optional(),
  eTag: z.string().optional(),
  createdDateTime: z.iso.datetime({ offset: true }).optional(),
  lastModifiedDateTime: z.iso.datetime({ offset: true }).optional()
});

export let listItemEventSchema = z.object({
  type: z.enum(['list_item.changed', 'list_item.deleted']),
  eventId: z.string().min(1),
  item: listItemOutputSchema
});

export let deltaItemSchema = z.object({
  id: listItemOutputSchema.shape.itemId,
  eTag: listItemOutputSchema.shape.eTag.nullish(),
  webUrl: listItemOutputSchema.shape.webUrl.nullish(),
  createdDateTime: listItemOutputSchema.shape.createdDateTime.nullish(),
  lastModifiedDateTime: listItemOutputSchema.shape.lastModifiedDateTime.nullish(),
  fields: z.object({ Title: z.string().nullish() }).nullish(),
  deleted: z.object({}).nullish()
});
