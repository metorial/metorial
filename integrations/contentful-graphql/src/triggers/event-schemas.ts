import { z } from 'zod';

const resourceId = z.string().min(1).max(256);
const publishedAt = z.iso.datetime({ offset: true });

export const assetOutputSchema = z.object({
  assetId: resourceId,
  spaceId: resourceId,
  environmentId: resourceId,
  publishedAt
});

export const assetPublishedEventSchema = assetOutputSchema.extend({
  kind: z.literal('asset.published'),
  region: z.enum(['us', 'eu'])
});

export const assetCollectionSchema = z.object({
  assetCollection: z.object({
    skip: z.number().int().nonnegative(),
    limit: z.number().int().positive(),
    total: z.number().int().nonnegative(),
    items: z.array(
      z.object({
        sys: z.object({
          id: resourceId,
          spaceId: resourceId,
          environmentId: resourceId,
          publishedAt
        })
      })
    )
  })
});
