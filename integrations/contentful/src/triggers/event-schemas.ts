import { z } from 'zod';
import { resourceId } from '../lib/schemas';

const actions = [
  'create',
  'save',
  'publish',
  'unpublish',
  'archive',
  'unarchive',
  'delete'
] as const;
export const topics = ['Entry', 'Asset'].flatMap(family =>
  actions.map(action => `${family}.${action}`)
);
const link = z.looseObject({ sys: z.looseObject({ id: resourceId }) });
export const entityPayload = z
  .object({
    sys: z
      .object({
        id: resourceId,
        type: z.enum(['Entry', 'Asset', 'DeletedEntry', 'DeletedAsset']),
        space: link,
        environment: link,
        contentType: link.optional(),
        updatedAt: z.string().optional(),
        deletedAt: z.string().optional()
      })
      .passthrough(),
    fields: z.record(z.string(), z.unknown()).optional()
  })
  .passthrough();

export const eventSchema = z.object({
  id: z.string().min(1).max(512),
  kind: z.enum(['Entry', 'Asset']),
  action: z.enum(actions),
  spaceId: resourceId,
  environmentId: resourceId,
  resourceId,
  contentTypeId: resourceId.optional(),
  payload: entityPayload
});
