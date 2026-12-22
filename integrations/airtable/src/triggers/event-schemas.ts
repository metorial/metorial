import { z } from 'zod';

export const baseId = z.string().regex(/^app[A-Za-z0-9]{14}$/);
export const webhookId = z.string().regex(/^ach[A-Za-z0-9]{14}$/);
const tableId = z.string().regex(/^tbl[A-Za-z0-9]{14}$/);
const recordId = z.string().regex(/^rec[A-Za-z0-9]{14}$/);
const timestamp = z.iso.datetime({ offset: true });
export const cursor = z.number().int().positive();
const cells = z.record(z.string(), z.unknown());
const createdRecord = z.object({ createdTime: timestamp, cellValuesByFieldId: cells });
const changedRecord = z.object({ current: z.object({ cellValuesByFieldId: cells }) });
export const notificationSchema = z.object({
  base: z.object({ id: baseId }),
  webhook: z.object({ id: webhookId }),
  timestamp
});
export const recordKinds = ['record_created', 'record_updated', 'record_deleted'] as const;
export const recordChangeOutputSchema = z.object({
  baseId,
  tableId,
  recordId,
  changedAt: timestamp,
  transactionNumber: cursor,
  source: z.string(),
  recordCreatedAt: timestamp.optional(),
  cellValuesByFieldId: cells.optional()
});
export const recordChangeSchema = recordChangeOutputSchema.extend({
  kind: z.enum(recordKinds),
  eventId: z.string().min(1)
});
export const wakeupSchema = z.object({ kind: z.literal('records_sync'), baseId, webhookId });
export const airtableEventSchema = z.discriminatedUnion('kind', [
  wakeupSchema,
  recordChangeSchema
]);

const webhooksPayloadHeader = z.object({
  timestamp,
  baseTransactionNumber: cursor,
  payloadFormat: z.literal('v0'),
  actionMetadata: z.object({ source: z.string() })
});
const changePayloadSchema = webhooksPayloadHeader.extend({
  error: z.undefined().optional(),
  changedTablesById: z
    .record(
      tableId,
      z.object({
        createdRecordsById: z.record(recordId, createdRecord).optional(),
        changedRecordsById: z.record(recordId, changedRecord).optional(),
        destroyedRecordIds: z.array(recordId).optional()
      })
    )
    .optional(),
  createdTablesById: z
    .record(
      tableId,
      z.object({
        recordsById: z.record(recordId, createdRecord).optional()
      })
    )
    .optional()
});
export type AirtableChangePayload = z.output<typeof changePayloadSchema>;

export const payloadPageSchema = z.object({
  cursor,
  mightHaveMore: z.boolean(),
  payloads: z.array(
    z.union([
      changePayloadSchema,
      webhooksPayloadHeader.extend({ error: z.literal(true), code: z.string().min(1) })
    ])
  )
});
