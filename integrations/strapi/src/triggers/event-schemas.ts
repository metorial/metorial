import { z } from 'zod';

export const entryTypes = [
  'entry.create',
  'entry.update',
  'entry.delete',
  'entry.publish',
  'entry.unpublish'
] as const;
export const mediaTypes = ['media.create', 'media.update', 'media.delete'] as const;
const timestamp = z.iso.datetime();
const id = z.number().int().positive();
const text = z.string().min(1);
export const envelope = z.object({ event: text, createdAt: timestamp });

const resource = z.object({
  id,
  documentId: text.optional(),
  updatedAt: timestamp.optional()
});
const source = z.object({ id: text, instanceUrl: text, createdAt: timestamp });
export const entryEvent = source.extend({
  event: z.enum(entryTypes),
  model: text,
  uid: text.optional(),
  recordId: text,
  entry: resource.extend({ locale: text.nullish(), publishedAt: timestamp.nullish() })
});
export const mediaEvent = source.extend({
  event: z.enum(mediaTypes),
  recordId: text,
  media: resource.extend({ name: text.optional(), mime: text.optional() })
});
export const eventSchema = z.discriminatedUnion('event', [entryEvent, mediaEvent]);
