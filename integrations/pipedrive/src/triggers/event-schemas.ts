import { z } from 'zod';

export const dealAction = z.enum(['create', 'change', 'delete']);
export const webhookType = z.enum(['general', 'application']);
const decimalId = z.string().regex(/^[1-9]\d{0,19}$/);
export const numericId = z.number().int().positive();
const payloadId = z.union([decimalId, numericId]).transform(String);

export const webhookEnvelope = z
  .object({
    meta: z
      .object({
        action: z.string().min(1),
        entity: z.string().min(1),
        company_id: payloadId,
        webhook_id: payloadId,
        webhook_owner_id: payloadId,
        type: webhookType,
        version: z.literal('2.0'),
        id: z.uuid(),
        timestamp: z.iso.datetime({ offset: true })
      })
      .passthrough()
  })
  .passthrough();

const dealSnapshot = z
  .object({
    id: numericId.optional(),
    title: z.string().nullable().optional(),
    status: z.string().nullable().optional(),
    stage_id: numericId.nullable().optional(),
    pipeline_id: numericId.nullable().optional(),
    owner_id: numericId.nullable().optional(),
    org_id: numericId.nullable().optional(),
    person_id: numericId.nullable().optional()
  })
  .passthrough();

export const dealEvent = z
  .object({
    meta: webhookEnvelope.shape.meta.extend({
      action: dealAction,
      entity: z.literal('deal'),
      entity_id: payloadId,
      user_id: payloadId
    }),
    data: dealSnapshot.nullable(),
    previous: dealSnapshot.nullable()
  })
  .refine(({ meta, data, previous }) => {
    if (meta.action === 'create') return data !== null && previous === null;
    if (meta.action === 'delete') return data === null && previous !== null;
    return data !== null && previous !== null;
  });

export const dealOutput = z.object({
  companyId: z.string(),
  dealId: z.string(),
  actorId: z.string(),
  occurredAt: z.string(),
  title: z.string().nullable().optional(),
  status: z.string().nullable().optional(),
  pipelineId: numericId.nullable().optional(),
  stageId: numericId.nullable().optional(),
  deal: dealSnapshot.nullable(),
  previous: dealSnapshot.nullable()
});
