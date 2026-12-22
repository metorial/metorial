import { z } from 'zod';

export const recordEventType = z.enum(['record.created', 'record.updated', 'record.deleted']);

const recordIdentity = z.object({
  workspace_id: z.uuid(),
  object_id: z.uuid(),
  record_id: z.uuid()
});

export const webhookEnvelope = z.object({
  webhook_id: z.uuid(),
  events: z
    .array(
      z
        .object({
          event_type: z.string().min(1),
          id: z.object({ workspace_id: z.uuid() }).passthrough()
        })
        .passthrough()
    )
    .min(1)
});

const actor = z.object({ type: z.string().nullable(), id: z.string().nullable() });

export const recordEvent = z
  .object({
    event_type: recordEventType,
    id: recordIdentity.extend({ attribute_id: z.uuid().optional() }),
    actor: actor.nullable().optional()
  })
  .refine(event => event.event_type !== 'record.updated' || !!event.id.attribute_id);

export const deliveredRecordEvent = z.object({
  deliveryEventId: z.string(),
  event: recordEvent
});

export const recordOutput = z.object({
  workspaceId: z.string(),
  objectId: z.string(),
  recordId: z.string(),
  attributeId: z.string().optional(),
  actor: actor.nullable().optional()
});
