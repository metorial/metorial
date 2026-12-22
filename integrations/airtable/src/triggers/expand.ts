import { parseWithServiceError, type SlateWebhookExpandHandler } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { airtableServiceError } from '../lib/errors';
import {
  type AirtableChangePayload,
  baseId,
  cursor,
  payloadPageSchema,
  type recordChangeSchema,
  wakeupSchema,
  webhookId
} from './event-schemas';
import { type AirtableWebhookAuth, airtableRegistrationSchema } from './registration';

const pageSize = 20;
const pageBudget = 4;
const eventBudget = 500;
const stateRetention = 14 * 24 * 60 * 60 * 1000;
const stateBudget = 10000;
const checkpointSchema = z.object({
  webhookId,
  cursor,
  eventOffset: z.number().int().nonnegative(),
  lastReadAt: z.number().int().nonnegative()
});
const stateSchema = z.object({ cursors: z.record(baseId, checkpointSchema) });
type Checkpoint = z.infer<typeof checkpointSchema>;
type RecordChange = z.infer<typeof recordChangeSchema>;

function* recordEvents(
  base: string,
  hook: string,
  sequence: number,
  payload: AirtableChangePayload
): Generator<RecordChange> {
  const common = {
    baseId: base,
    changedAt: payload.timestamp,
    transactionNumber: payload.baseTransactionNumber,
    source: payload.actionMetadata.source
  };
  const tables = new Set([
    ...Object.keys(payload.changedTablesById ?? {}),
    ...Object.keys(payload.createdTablesById ?? {})
  ]);
  for (const tableId of [...tables].sort()) {
    const table = payload.changedTablesById?.[tableId];
    const created = {
      ...payload.createdTablesById?.[tableId]?.recordsById,
      ...table?.createdRecordsById
    };
    const changed = table?.changedRecordsById ?? {};
    const byId = ([a]: [string, unknown], [b]: [string, unknown]) =>
      a < b ? -1 : a > b ? 1 : 0;
    for (const [recordId, record] of Object.entries(created).sort(byId)) {
      yield {
        ...common,
        kind: 'record_created',
        eventId: `${hook}:${sequence}:${tableId}:${recordId}:created`,
        tableId,
        recordId,
        recordCreatedAt: record.createdTime,
        cellValuesByFieldId: record.cellValuesByFieldId
      };
    }
    for (const [recordId, record] of Object.entries(changed).sort(byId)) {
      yield {
        ...common,
        kind: 'record_updated',
        eventId: `${hook}:${sequence}:${tableId}:${recordId}:updated`,
        tableId,
        recordId,
        cellValuesByFieldId: record.current.cellValuesByFieldId
      };
    }
    for (const recordId of [...new Set(table?.destroyedRecordIds)].sort()) {
      yield {
        ...common,
        kind: 'record_deleted',
        eventId: `${hook}:${sequence}:${tableId}:${recordId}:deleted`,
        tableId,
        recordId
      };
    }
  }
}

export const expandAirtableWebhook: SlateWebhookExpandHandler<
  {},
  AirtableWebhookAuth
> = async ctx => {
  const saved = parseWithServiceError(
    airtableRegistrationSchema,
    ctx.input.webhookRegistrationPayload,
    'Invalid saved Airtable webhook.'
  );
  if (
    (saved.webhookClientId && saved.webhookClientId !== ctx.auth.webhookClientId) ||
    (saved.webhookPatUserId && ctx.auth.webhookClientId)
  ) {
    throw airtableServiceError('The Airtable connection does not match the saved webhook.');
  }
  if (ctx.input.payload !== null) {
    const ping = parseWithServiceError(
      wakeupSchema,
      ctx.input.payload,
      'Invalid Airtable notification.'
    );
    if (ping.baseId !== saved.baseId || ping.webhookId !== saved.webhookId) {
      throw airtableServiceError(
        'The Airtable notification does not match the saved webhook.'
      );
    }
  }
  const state = parseWithServiceError(
    stateSchema,
    ctx.input.state ?? { cursors: {} },
    'Invalid saved Airtable webhook cursor state.'
  );
  const now = Date.now();
  const cursors = Object.fromEntries(
    Object.entries(state.cursors).filter(
      ([, value]) => value.lastReadAt >= now - stateRetention
    )
  );
  const previous = cursors[saved.baseId];
  if (!previous && Object.keys(cursors).length >= stateBudget) {
    throw airtableServiceError('Too many Airtable webhook cursors are active.');
  }
  const checkpoint: Checkpoint =
    previous?.webhookId === saved.webhookId
      ? { ...previous, lastReadAt: now }
      : { webhookId: saved.webhookId, cursor: 1, eventOffset: 0, lastReadAt: now };
  cursors[saved.baseId] = checkpoint;
  const events: { payload: RecordChange; idempotencyKey: string }[] = [];
  const finish = () => ({ events, updatedState: { cursors } });
  const client = new Client({ ...ctx.auth, baseId: saved.baseId });
  for (let page = 0; page < pageBudget; page++) {
    const result = parseWithServiceError(
      payloadPageSchema,
      await client.getWebhookPayloads(saved.webhookId, checkpoint.cursor, pageSize),
      'Airtable returned an invalid webhook change page.'
    );
    // The response cursor is after the last returned payload. A base transaction can
    // span several payloads, so deduplicate by the per-hook payload sequence instead.
    const first = result.cursor - result.payloads.length;
    if (
      result.payloads.length > pageSize ||
      first < checkpoint.cursor ||
      (!result.payloads.length &&
        (result.mightHaveMore || result.cursor !== checkpoint.cursor))
    ) {
      throw airtableServiceError('Airtable returned inconsistent webhook cursor data.');
    }
    if (first > checkpoint.cursor) {
      ctx.warn({ message: 'airtable_webhook_payload_retention_gap' });
      checkpoint.eventOffset = 0;
    }
    for (const [index, payload] of result.payloads.entries()) {
      const sequence = first + index;
      if (payload.error) {
        const invalid = payload.code === 'INVALID_FILTERS' || payload.code === 'INVALID_HOOK';
        ctx.warn({
          reason: invalid
            ? 'airtable_webhook_invalidated'
            : 'airtable_webhook_change_unavailable',
          message: invalid
            ? 'Airtable invalidated this webhook. Recreate the record-event subscription for this base to resume receiving new changes.'
            : 'Airtable could not provide this change. Continuing with other available changes.',
          baseId: saved.baseId,
          cursor: sequence
        });
        // An error payload is a log entry, not a failed read. It can contain the
        // change that invalidated the hook, but that is not a normal record event.
        checkpoint.cursor = sequence + 1;
        checkpoint.eventOffset = 0;
        continue;
      }
      let offset = 0;
      const alreadyEmitted = sequence === checkpoint.cursor ? checkpoint.eventOffset : 0;
      for (const event of recordEvents(saved.baseId, saved.webhookId, sequence, payload)) {
        if (offset >= alreadyEmitted) {
          if (events.length === eventBudget) {
            checkpoint.cursor = sequence;
            checkpoint.eventOffset = offset;
            return finish();
          }
          events.push({ payload: event, idempotencyKey: event.eventId });
        }
        offset++;
      }
      if (offset < alreadyEmitted) {
        throw airtableServiceError(
          'Airtable returned a different payload for the saved webhook cursor.'
        );
      }
      checkpoint.cursor = sequence + 1;
      checkpoint.eventOffset = 0;
    }
    if (!result.mightHaveMore || events.length === eventBudget) return finish();
  }
  ctx.warn({ message: 'airtable_webhook_expansion_page_limit' });
  return finish();
};
