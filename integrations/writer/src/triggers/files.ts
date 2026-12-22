import { createHash } from 'node:crypto';
import {
  assertNewPageToken,
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { WriterClient } from '../lib/client';
import { spec } from '../spec';

const DAY = 86_400_000;
const PAGE_SIZE = 100;
const MAX_PAGES = 20;
const ms = z.number().int().nonnegative();
const id = z.string().min(1).max(256);
const status = z.enum(['in_progress', 'completed', 'failed']);
const file = z.object({
  fileId: id,
  name: z.string(),
  createdAt: z.iso.datetime({ offset: true }),
  graphIds: z.array(id),
  status: z.string()
});
const page = z.object({
  data: z.array(file).max(PAGE_SIZE),
  hasMore: z.boolean(),
  lastId: id.nullish()
});
const position = z.object({ fileId: id, status: z.string(), revision: ms });
const stateSchema = z
  .object({
    credentialScope: z.string(),
    startedAt: ms,
    scannedAt: ms,
    files: z.array(position).max(PAGE_SIZE * MAX_PAGES)
  })
  .refine(value => value.scannedAt >= value.startedAt);
const output = file.extend({ status });
const event = output.extend({
  type: z.enum(['file.uploaded', 'file.processing_completed', 'file.processing_failed']),
  revision: ms
});
type Event = z.infer<typeof event>;
const identity = (token: string) => ({
  credentialScope: createHash('sha256').update(token).digest('base64url')
});
const eventId = (row: Event) =>
  row.type === 'file.uploaded'
    ? `${row.type}:${row.fileId}`
    : `${row.type}:${row.fileId}:${row.revision}`;
const sourceError = (message: string) =>
  createApiServiceError(message, { reason: 'writer_file_poll_invalid' });

export const fileEvents = triggerGroup(spec, {
  key: 'file_activity',
  name: 'File Activity',
  eventSchema: event
})
  .routingMatchers(async ctx => [identity(ctx.auth.token)])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const scope = identity(ctx.auth.token);
      const previous =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid saved Writer file checkpoint.'
            );
      const state = previous?.credentialScope === scope.credentialScope ? previous : null;
      const now = Date.now();
      if (state && now <= state.scannedAt) return { events: [] };
      const start = state?.startedAt ?? now;
      const floor = now - DAY;
      const client = new WriterClient(ctx.auth.token);
      const old = new Map(state?.files.map(row => [row.fileId, row]));
      const files = new Map<string, z.infer<typeof position>>();
      const events: { payload: Event; idempotencyKey: string }[] = [];
      const emit = (payload: Event) =>
        events.push({ payload, idempotencyKey: eventId(payload) });
      const cursors = new Set<string>();
      let after: string | undefined;
      let newestAllowed = Number.POSITIVE_INFINITY;
      for (let i = 0; i < MAX_PAGES; i++) {
        const batch = parseWithServiceError(
          page,
          await client.listFiles({ limit: PAGE_SIZE, order: 'desc', after }),
          'Writer returned an invalid file page.'
        );
        for (const row of batch.data) {
          const created = Date.parse(row.createdAt);
          if (created > newestAllowed)
            throw sourceError('Writer returned files out of creation order.');
          newestAllowed = created;
          if (created >= now || created < floor || files.has(row.fileId)) continue;
          const before = old.get(row.fileId);
          const revision = (before?.revision ?? 0) + (before?.status === row.status ? 0 : 1);
          files.set(row.fileId, { fileId: row.fileId, status: row.status, revision });
          const parsed = output.safeParse(row);
          if (!state || !parsed.success) continue;
          if (!before && created >= start)
            emit({ ...parsed.data, type: 'file.uploaded', revision });
          if (before?.status === row.status || (!before && created < start)) continue;
          if (row.status === 'completed')
            emit({ ...parsed.data, type: 'file.processing_completed', revision });
          if (row.status === 'failed')
            emit({ ...parsed.data, type: 'file.processing_failed', revision });
        }
        if (!batch.hasMore || newestAllowed < floor) {
          return {
            events,
            updatedState: {
              ...scope,
              startedAt: start,
              scannedAt: now,
              files: [...files.values()]
            }
          };
        }
        const next = batch.lastId ?? batch.data.at(-1)?.fileId;
        if (!next) throw sourceError('Writer omitted the next file cursor.');
        assertNewPageToken(cursors, next, () => sourceError('Writer repeated a file cursor.'));
        after = next;
      }
      throw sourceError('Writer file history exceeded the polling page limit.');
    }
  })
  .build();

function fileTrigger(type: Event['type'], key: string, name: string, description: string) {
  const input = event.extend({ type: z.literal(type) });
  return SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(fileEvents)
    .input(input)
    .output(output)
    .eventAttributes(['fileId', 'graphIds', 'status'])
    .matches(payload => input.safeParse(payload).success)
    .map(async ({ input: { type, revision, ...fields } }) => ({
      type,
      id: eventId({ type, revision, ...fields }),
      output: fields
    }))
    .build();
}

export const fileUploaded = fileTrigger(
  'file.uploaded',
  'file_uploaded',
  'File Uploaded',
  'A new upload appears in Writer files.'
);
export const fileProcessingCompleted = fileTrigger(
  'file.processing_completed',
  'file_processing_completed',
  'File Processing Completed',
  'A Writer file finished processing.'
);
export const fileProcessingFailed = fileTrigger(
  'file.processing_failed',
  'file_processing_failed',
  'File Processing Failed',
  'Writer reported a file processing failure.'
);
