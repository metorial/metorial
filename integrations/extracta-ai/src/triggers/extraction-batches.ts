import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const resourceId = z.string().min(1).max(256);
const epochMillis = z.number().int().min(0).max(8_640_000_000_000_000);
const batch = z.object({
  startTime: z
    .string()
    .regex(/^\d{1,16}$/)
    .transform(Number)
    .pipe(epochMillis),
  status: z.string().min(1),
  filesNo: z.number().int().nonnegative().optional(),
  origin: z.string().optional()
});
const view = z.object({
  extractionId: resourceId,
  extractionDetails: z
    .object({
      name: z.string().optional(),
      status: z.string().optional(),
      batches: z.record(resourceId, batch).optional()
    })
    // A template that has never run may omit batches and report another status.
    .refine(details => details.batches !== undefined || details.status !== 'has batches')
});
const selectionSchema = z.object({
  extractionId: resourceId.describe(
    'Extraction template ID. Use View Extraction to verify it.'
  )
});
const eventSchema = z.object({
  extractionId: resourceId,
  extractionName: z.string().optional(),
  batchId: resourceId,
  startedAt: z.iso.datetime(),
  status: z.literal('finished'),
  fileCount: batch.shape.filesNo,
  origin: batch.shape.origin
});
const maxEvents = 2000;
const maxTracked = 10_000;
const maxStateBytes = 1_000_000;
const overlapMs = 60 * 60_000;
const missingRetentionMs = 24 * overlapMs;
const pendingRow = z.object({ id: resourceId, missingSince: epochMillis.optional() });
const batchPosition = z.object({ id: resourceId, at: epochMillis });
const stateSchema = selectionSchema.extend({
  connection: z.string().length(64),
  startedAt: epochMillis,
  through: epochMillis,
  drainThrough: epochMillis.optional(),
  closedThrough: batchPosition.optional(),
  pending: z.array(z.union([resourceId, pendingRow])).max(maxTracked),
  finished: z.array(batchPosition).max(maxTracked)
});
type BatchPosition = z.infer<typeof batchPosition>;
const comparePosition = (a: BatchPosition, b: BatchPosition) =>
  a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const binding = (token: string) => createHash('sha256').update(token).digest('hex');
const eventId = (extractionId: string, batchId: string) =>
  JSON.stringify([extractionId, batchId]);

// https://docs.extracta.ai/data-extraction-api/api-endpoints-data-extraction/2.-view-extraction
export const extractionBatches = triggerGroup(spec, {
  key: 'extraction_batches',
  name: 'Extraction Batches',
  description: 'Watch an Extracta.ai template for newly finished extraction batches.',
  selectionSchema,
  eventSchema
})
  .routingMatchers(async ctx => [{ connection: binding(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { extractionId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select an Extracta.ai extraction template.'
      );
      const connection = binding(ctx.auth.token);
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid Extracta.ai checkpoint.'
            );
      const state =
        saved?.extractionId === extractionId && saved.connection === connection ? saved : null;
      const now = Math.max(Date.now(), state?.through ?? 0);
      const client = new Client(ctx.auth.token);
      const result = parseWithServiceError(
        view,
        await client.viewExtraction(extractionId),
        'Extracta.ai returned an invalid extraction template.'
      );
      const { extractionDetails } = result;
      if (result.extractionId !== extractionId) {
        throw createApiServiceError(
          'Extracta.ai returned a different or incomplete extraction.'
        );
      }

      const startedAt = state?.startedAt ?? now;
      const from = (state?.through ?? now) - overlapMs;
      const through = state?.drainThrough ?? now;
      const closedThrough = state?.closedThrough;
      const pending = new Map(
        (state?.pending ?? []).map(row => {
          const entry = typeof row === 'string' ? { id: row } : row;
          return [entry.id, entry.missingSince] as const;
        })
      );
      const finished = new Map((state?.finished ?? []).map(({ id, at }) => [id, at]));
      const batches = extractionDetails.batches ?? {};
      // Only a valid snapshot can start or extend a missing period. A batch that
      // reappears clears that period, even if it is now older than the overlap.
      for (const [batchId, missingSince] of pending) {
        if (Object.hasOwn(batches, batchId)) pending.set(batchId, undefined);
        else if (missingSince === undefined) pending.set(batchId, now);
        else if (now - missingSince >= missingRetentionMs) pending.delete(batchId);
      }

      const candidates: (BatchPosition & { payload: z.infer<typeof eventSchema> })[] = [];
      for (const [batchId, row] of Object.entries(batches)) {
        if (row.startTime > through || finished.has(batchId)) continue;
        const position = { id: batchId, at: row.startTime };
        if (
          !pending.has(batchId) &&
          state &&
          (row.startTime <= startedAt ||
            row.startTime < from ||
            (closedThrough && comparePosition(position, closedThrough) <= 0))
        ) {
          continue;
        }
        if (row.status !== 'finished') {
          // A first snapshot baselines finished rows, but keeps any running jobs.
          pending.set(batchId, undefined);
          continue;
        }
        if (!state) continue;
        candidates.push({
          ...position,
          payload: {
            extractionId,
            extractionName: extractionDetails.name,
            batchId,
            startedAt: new Date(row.startTime).toISOString(),
            status: row.status,
            fileCount: row.filesNo,
            origin: row.origin
          }
        });
      }
      // Keep the upper bound fixed until the window drains. Known pending rows
      // remain eligible even behind the compacted completion cursor.
      candidates.sort(comparePosition);
      const deferred = candidates.slice(maxEvents);
      for (const { id } of deferred) pending.set(id, undefined);
      const draining = deferred.length > 0;
      const events = candidates.slice(0, maxEvents).map(({ id, at, payload }) => {
        finished.set(id, at);
        pending.delete(id);
        return { payload, idempotencyKey: eventId(extractionId, id) };
      });
      const checkpointThrough = draining ? (state?.through ?? now) : through;
      const cutoff = checkpointThrough - overlapMs;
      const cursor = closedThrough && closedThrough.at >= cutoff ? closedThrough : undefined;
      const recent = [...finished]
        .map(([id, at]) => ({ id, at }))
        .filter(entry => entry.at >= cutoff && (!cursor || comparePosition(entry, cursor) > 0))
        .sort(comparePosition);
      const checkpoint = {
        extractionId,
        connection,
        startedAt,
        through: checkpointThrough,
        ...(draining ? { drainThrough: through } : {}),
        pending: [...pending].map(([id, missingSince]) => ({ id, missingSince }))
      };
      let firstExact = Math.max(0, recent.length - maxTracked);
      const save = (index: number) => ({
        ...checkpoint,
        closedThrough: recent[index - 1] ?? cursor,
        finished: recent.slice(index)
      });
      let updatedState = save(firstExact);
      if (
        firstExact < recent.length &&
        Buffer.byteLength(JSON.stringify(updatedState)) > maxStateBytes
      ) {
        // Budget for the largest possible new cursor and keep as much exact
        // overlap as fits. Prefix compaction never evicts known pending rows.
        const sizes = recent.map(entry => Buffer.byteLength(JSON.stringify(entry)) + 1);
        const cursorBytes = sizes.reduce((largest, size) => Math.max(largest, size), 0);
        const baseBytes = Buffer.byteLength(JSON.stringify({ ...checkpoint, finished: [] }));
        const journalBudget =
          maxStateBytes - baseBytes - cursorBytes - ',"closedThrough":'.length;
        let journalBytes = 0;
        let index = recent.length;
        for (; index > firstExact; index--) {
          const bytes = sizes[index - 1] ?? 0;
          if (journalBytes + bytes > journalBudget) break;
          journalBytes += bytes;
        }
        firstExact = index;
        updatedState = save(firstExact);
      }
      if (firstExact > 0) ctx.warn('extracta_ai_extraction_batch_overlap_compacted');
      if (
        updatedState.pending.length > maxTracked ||
        Buffer.byteLength(JSON.stringify(updatedState)) > maxStateBytes
      ) {
        ctx.warn('extracta_ai_extraction_batch_poll_limit');
        throw createApiServiceError(
          'This extraction exceeds the pending batch checkpoint capacity.'
        );
      }
      return { events, updatedState };
    }
  })
  .build();

export const extractionBatchFinished = SlateTrigger.create(spec, {
  key: 'extraction_batch_finished',
  name: 'Extraction Batch Finished'
})
  .triggerGroup(extractionBatches)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['extractionId', 'batchId', 'status', 'origin'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'extraction.batch_finished',
    id: eventId(input.extractionId, input.batchId),
    output: input
  }))
  .build();
