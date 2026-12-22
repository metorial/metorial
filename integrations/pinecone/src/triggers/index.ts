import { createHash } from 'node:crypto';
import {
  assertNewPageToken,
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import {
  isValidPineconeHost,
  normalizePineconeHost,
  PineconeAssistantClient,
  PineconeControlPlaneClient
} from '../lib/client';
import { pineconeServiceError } from '../lib/errors';
import { spec } from '../spec';

const pageSize = 100;
const pagesPerPoll = 5;
const maxPageTokens = 512;
const maxSeen = 4_000;
const overlapMs = 30 * 60 * 1_000;
const retentionMs = 30 * 24 * 60 * 60 * 1_000;
const assistantName = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
const selectionSchema = z.object({
  assistantName: assistantName.describe(
    'Name of an assistant in the connected Pinecone project.'
  )
});
const timestamp = z.iso.datetime({ offset: true });
const opaqueId = z.string().min(1).max(256);
const pageToken = z.string().min(1).max(2_048);
const operationType = z.enum([
  'upload_file',
  'upsert_file',
  'update_file_metadata',
  'delete_file'
]);
const terminalStatus = z.enum(['Completed', 'Failed']);
const assistantIdentity = z.object({
  name: assistantName,
  host: z.string().refine(isValidPineconeHost).transform(normalizePineconeHost),
  created_at: timestamp
});
const ms = z.number().int().nonnegative();
const stateSchema = z.object({
  sourceId: z.string(),
  activatedAt: ms,
  through: ms,
  continuation: z
    .object({
      until: ms,
      cursor: pageToken,
      cursorKeys: z.array(z.string()).min(1).max(maxPageTokens)
    })
    .optional(),
  seen: z.array(seenEntrySchema).max(maxSeen)
});

// https://docs.pinecone.io/reference/api/2026-04/assistant/list_operations
const operation = z.object({
  id: opaqueId,
  operation_type: z.string().min(1),
  status: z.string().min(1),
  file_id: opaqueId.nullish(),
  created_on: timestamp,
  completed_on: timestamp.nullish(),
  error_message: z.string().nullish()
});
const page = z.object({
  operations: z.array(operation).max(pageSize),
  pagination: z
    .object({ next: z.union([pageToken, z.literal('').transform(() => undefined)]) })
    .nullish()
});

const outputSchema = z.object({
  assistantName,
  operationId: opaqueId,
  operationType,
  fileId: opaqueId.nullable(),
  status: terminalStatus,
  createdAt: timestamp,
  completedAt: timestamp,
  errorMessage: z.string().nullable()
});
const eventSchema = outputSchema.extend({ eventId: z.string() });
type Event = z.infer<typeof eventSchema>;
type State = z.infer<typeof stateSchema>;

const digest = (value: string) => createHash('sha256').update(value).digest('hex');

export const assistantFileOperations = triggerGroup(spec, {
  key: 'assistant_file_operations',
  name: 'Assistant File Operations',
  description: 'Watch completed and failed file operations on one Pinecone Assistant.',
  selectionSchema,
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { assistantName } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a valid Pinecone assistant name.'
      );
      const token = ctx.auth.token;
      const now = Date.now();
      const assistant = parseWithServiceError(
        assistantIdentity,
        await new PineconeControlPlaneClient({ token }).describeAssistant(assistantName),
        'Pinecone did not return the identity of the selected assistant.'
      );
      if (assistant.name !== assistantName) {
        throw pineconeServiceError('Pinecone returned a different assistant.');
      }

      // The control plane authenticates the project-scoped key; the host is discovered
      // from that project. The creation timestamp distinguishes same-name replacements.
      const assistantKey = JSON.stringify([
        assistant.host,
        assistant.name,
        assistant.created_at
      ]);
      const sourceId = digest(assistantKey);
      if (ctx.input.state == null) {
        return {
          events: [],
          updatedState: { sourceId, activatedAt: now, through: now, seen: [] } satisfies State
        };
      }
      const state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'Invalid Pinecone assistant operation checkpoint.'
      );
      if (state.sourceId !== sourceId) {
        throw pineconeServiceError(
          'The selected Pinecone assistant changed. Enable a new callback.'
        );
      }
      // The API documents neither a completion time filter nor ordering. Scan every
      // page for a fixed time window and only move the watermark at the end.
      const from = Math.max(state.activatedAt, state.through - overlapMs);
      const until = state.continuation?.until ?? now;
      if (until <= from) return { events: [] };
      if (now - from >= retentionMs) {
        ctx.warn({
          message: 'Pinecone may have expired operations before this scan could read them.',
          data: { reason: 'pinecone_assistant_operations_retention' }
        });
      }
      const client = new PineconeAssistantClient({ token, assistantHost: assistant.host });
      let cursor = state.continuation?.cursor;
      const cursorKeys = new Set(state.continuation?.cursorKeys);
      const seen = new Map(state.seen.map(entry => [entry.key, entry]));
      const events: { payload: Event; idempotencyKey: string }[] = [];

      for (let i = 0; i < pagesPerPoll; i++) {
        const result = parseWithServiceError(
          page,
          await client.listOperations(assistant.name, {
            limit: pageSize,
            paginationToken: cursor
          }),
          'Invalid Pinecone assistant operation listing.'
        );
        for (const row of result.operations) {
          const type = operationType.safeParse(row.operation_type);
          const status = terminalStatus.safeParse(row.status);
          if (!type.success || !status.success) continue;
          if (!row.completed_on) {
            throw pineconeServiceError(
              'A terminal Pinecone operation did not include its completion timestamp.'
            );
          }
          const at = Date.parse(row.completed_on);
          if (at < from || at >= until) continue;

          const eventId = `pinecone:${digest(assistantKey)}:${row.id}:${status.data}`;
          const key = seenEntryKey(eventId);
          if (seen.has(key)) continue;
          seen.set(key, { key, at });
          events.push({
            idempotencyKey: eventId,
            payload: {
              eventId,
              assistantName: assistant.name,
              operationId: row.id,
              operationType: type.data,
              fileId: row.file_id ?? null,
              status: status.data,
              createdAt: row.created_on,
              completedAt: row.completed_on,
              errorMessage: row.error_message ?? null
            }
          });
        }
        cursor = result.pagination?.next;
        if (!cursor) break;
        assertNewPageToken(cursorKeys, seenEntryKey(cursor), () =>
          pineconeServiceError('Pinecone repeated an assistant operation pagination token.')
        );
        if (cursorKeys.size >= maxPageTokens) {
          throw pineconeServiceError(
            'Pinecone exceeded the assistant operation scan page limit.'
          );
        }
      }

      const updatedState: State = {
        sourceId,
        activatedAt: state.activatedAt,
        through: cursor ? state.through : until,
        ...(cursor && { continuation: { until, cursor, cursorKeys: [...cursorKeys] } }),
        seen: pruneSeenEntries(seen.values(), {
          cutoff: cursor ? from : until - overlapMs,
          maxEntries: maxSeen,
          onOverflow: dropped =>
            ctx.warn({
              message: 'Pinecone assistant operation deduplication history reached its limit.',
              data: { reason: 'pinecone_assistant_operations_dedup_limit', dropped }
            })
        })
      };
      return { events, updatedState };
    }
  })
  .routingMatchers(async ctx => [{ pineconeKey: digest(ctx.auth.token) }])
  .build();

const makeTrigger = (
  key: string,
  name: string,
  type: string,
  status: z.infer<typeof terminalStatus>
) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(assistantFileOperations)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['assistantName', 'operationId', 'operationType', 'fileId', 'status'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return event.success && event.data.status === status;
    })
    .map(async ({ input: { eventId, ...output } }) => ({ type, id: eventId, output }))
    .build();

export const assistantFileOperationCompleted = makeTrigger(
  'assistant_file_operation_completed',
  'Assistant File Operation Completed',
  'assistant.file_operation.completed',
  'Completed'
);
export const assistantFileOperationFailed = makeTrigger(
  'assistant_file_operation_failed',
  'Assistant File Operation Failed',
  'assistant.file_operation.failed',
  'Failed'
);
