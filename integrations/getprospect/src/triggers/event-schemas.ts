import { z } from 'zod';

export const apiVersion = '2026-10';
export const objectId = z.string().regex(/^[0-9a-f]{24}$/iu);
export const eventTypes = [
  'person.saved',
  'person.email_found',
  'company.saved',
  'job.finished'
] as const;
export const envelope = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  api_version: z.literal(apiVersion),
  created_at: z.iso.datetime({ offset: true }),
  webhook_id: objectId,
  data: z.record(z.string(), z.unknown())
});
const entity = z.object({ id: objectId }).passthrough();
const savedFields = z.object({
  saved_at: z.iso.datetime({ offset: true }),
  list_ids: z.array(objectId)
});
export const personSaved = envelope.extend({
  type: z.literal('person.saved'),
  data: savedFields.extend({ person: entity }).passthrough()
});
export const personEmailFound = envelope.extend({
  type: z.literal('person.email_found'),
  data: z.object({ person: entity }).passthrough()
});
export const companySaved = envelope.extend({
  type: z.literal('company.saved'),
  data: savedFields.extend({ company: entity }).passthrough()
});
export const jobFinished = envelope.extend({
  type: z.literal('job.finished'),
  data: z
    .object({
      job: entity.extend({
        type: z.string().min(1),
        status: z.enum(['done', 'failed', 'cancelled'])
      }),
      links: z
        .object({
          self: z.string(),
          job: z.string(),
          results: z.string().nullable().optional()
        })
        .passthrough()
    })
    .passthrough()
});
export const schemas = {
  'person.saved': personSaved,
  'person.email_found': personEmailFound,
  'company.saved': companySaved,
  'job.finished': jobFinished
};
export const registrationSchema = z.object({
  workspaceId: z.number().int().positive(),
  webhookId: objectId,
  url: z.url({ protocol: /^https$/ }).max(2048),
  secret: z.string().min(1)
});
