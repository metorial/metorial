import { z } from 'zod';

let id = z.string().min(1).max(512);
export let timestamp = z.iso.datetime({ offset: true });
export let pageOutputSchema = z.object({
  accountId: id,
  pageId: id,
  sectionId: id.optional(),
  title: z.string().optional(),
  webUrl: z.string().optional(),
  createdDateTime: timestamp.optional(),
  lastModifiedDateTime: timestamp
});

export let pageEventSchema = z.object({
  type: z.literal('page.changed'),
  eventId: z.string().min(1),
  page: pageOutputSchema
});

export let graphPageSchema = z.object({
  id,
  title: z.string().nullish(),
  parentSection: z.object({ id }).nullish(),
  createdDateTime: timestamp.nullish(),
  lastModifiedDateTime: timestamp,
  links: z.object({ oneNoteWebUrl: z.object({ href: z.string() }).nullish() }).nullish()
});
