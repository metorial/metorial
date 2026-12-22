import { z } from 'zod';

export const repositoryName = z
  .string()
  .max(63)
  .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/)
  .meta({
    title: 'Repository name',
    description: 'Repository subdomain from the Prismic dashboard URL.'
  });

const id = z.string().min(1);
const release = z.object({
  id,
  ref: id.optional(),
  label: z.string().optional(),
  scheduledAt: z.number().nullable().optional(),
  documents: z.array(id).optional()
});
export const changeDetails = z.object({
  masterRef: id.optional(),
  documents: z.array(id).optional(),
  releases: z
    .object({
      addition: z.array(release).optional(),
      update: z.array(release).optional(),
      deletion: z.array(release).optional()
    })
    .optional()
});

export const envelope = z.object({
  type: id,
  domain: repositoryName,
  apiUrl: z.url(),
  secret: z.string().nullish()
});

export const eventSchema = changeDetails.extend({
  id,
  repositoryName
});
