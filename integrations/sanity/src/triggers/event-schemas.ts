import { z } from 'zod';
import { dataset, documentId, opaqueId, projectId } from '../lib/schemas';

export const operations = ['create', 'update', 'delete'] as const;
export const projection = `{
  "projectId": sanity::projectId(),
  "dataset": sanity::dataset(),
  "operation": delta::operation(),
  "before": before(){_id,_type,_rev,_updatedAt},
  "after": after(){_id,_type,_rev,_updatedAt}
}`;
const snapshot = z.object({
  _id: documentId,
  _type: z.string().min(1),
  _rev: opaqueId,
  _updatedAt: z.iso.datetime()
});
export const deliverySchema = z.object({
  projectId,
  dataset,
  operation: z.string().min(1),
  before: snapshot.nullable(),
  after: snapshot.nullable()
});
export const eventSchema = deliverySchema.extend({
  operation: z.enum(operations),
  id: opaqueId,
  documentId,
  documentType: z.string().min(1)
});
