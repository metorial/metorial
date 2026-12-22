import { createHash } from 'node:crypto';
import {
  assertNewPageToken,
  createApiServiceError,
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { spec } from '../spec';

const pageSize = 100;
const maxPages = 5;
const maxScanPages = 50;
const overlapMs = 30 * 60_000;
const maxSeen = 10_000;
const status = z.enum(['completed', 'failed']);
const timestamp = z.iso.datetime({ offset: true });
const batchId = z.uuid();
const pageSchema = z.object({
  jobs: z
    .array(
      z.object({
        batch_id: batchId,
        status: z.string(),
        entity: z.string().min(1),
        action: z.string().min(1),
        created_at: timestamp.nullable(),
        completed_at: timestamp.nullable(),
        result_count: z.int().nonnegative()
      })
    )
    .max(pageSize),
  next_cursor: batchId.nullable(),
  has_more: z.boolean()
});
const eventSchema = z.object({
  batchId,
  status,
  entity: z.string().min(1),
  action: z.string().min(1),
  createdAt: timestamp.nullable(),
  completedAt: timestamp,
  resultCount: z.int().nonnegative()
});
const checkpoint = z
  .object({
    startedAt: z.int().nonnegative(),
    checkedAt: z.int().nonnegative().nullable(),
    seen: z.array(seenEntrySchema).max(maxSeen),
    scan: z
      .object({
        through: z.int().nonnegative(),
        cursors: z
          .array(batchId)
          .min(1)
          .max(maxScanPages - 1)
      })
      .optional()
  })
  .refine(
    state =>
      (state.checkedAt === null || state.startedAt <= state.checkedAt) &&
      (!state.scan || (state.checkedAt ?? state.startedAt) <= state.scan.through)
  );

async function listBatchJobs(token: string, cursor: string | undefined) {
  const url = new URL('https://api.crustdata.com/batch/');
  url.searchParams.set('limit', String(pageSize));
  if (cursor) url.searchParams.set('cursor', cursor);
  // Keep raw upstream metadata out of the tool client's HTTP traces.
  const response = await fetch(url, {
    method: 'GET',
    headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
    redirect: 'error',
    signal: AbortSignal.timeout(10_000)
  }).catch(() => {
    throw createApiServiceError('Could not read the Crustdata Batch API.');
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw createApiServiceError('The Crustdata Batch API rejected the request.', {
      upstreamStatus: response.status
    });
  }
  const data: unknown = await response.json().catch(() => {
    throw createApiServiceError('Crustdata returned invalid batch JSON.');
  });
  return parseWithServiceError(
    pageSchema,
    data,
    'Crustdata returned an invalid batch jobs page.'
  );
}

export const batchEvents = triggerGroup(spec, {
  key: 'batch_events',
  name: 'Batch Events',
  eventSchema
})
  .routingMatchers(async ctx => [
    { credentialScope: createHash('sha256').update(ctx.auth.token).digest('base64url') }
  ])
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      const state = parseWithServiceError(
        checkpoint.nullish(),
        ctx.input.state,
        'The saved Crustdata batch checkpoint is invalid.'
      );
      const now = Date.now();
      const startedAt = state?.startedAt ?? now;
      const checkedAt = state?.checkedAt ?? null;
      const through = state?.scan?.through ?? now;
      if (now < (checkedAt ?? startedAt) || now < through) return { events: [] };
      const from = Math.max(startedAt, (checkedAt ?? startedAt) - overlapMs);
      const seen = new Map(state?.seen.map(entry => [entry.key, entry]));
      const cursors = new Set(state?.scan?.cursors);
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let cursor = state?.scan?.cursors.at(-1);

      for (let pageIndex = 0; pageIndex < maxPages; pageIndex++) {
        const page = await listBatchJobs(ctx.auth.token, cursor);
        if (page.has_more !== (page.next_cursor !== null)) {
          throw createApiServiceError('Crustdata returned inconsistent batch pagination.');
        }
        for (const row of page.jobs) {
          const terminal = status.safeParse(row.status);
          if (!terminal.success || !row.completed_at) continue;
          const at = Date.parse(row.completed_at);
          if (at <= startedAt || at < from || at > through) continue;
          const idempotencyKey = row.batch_id;
          const key = seenEntryKey(idempotencyKey);
          if (seen.has(key)) continue;
          seen.set(key, { key, at });
          events.push({
            idempotencyKey,
            payload: {
              batchId: row.batch_id,
              status: terminal.data,
              entity: row.entity,
              action: row.action,
              createdAt: row.created_at,
              completedAt: row.completed_at,
              resultCount: row.result_count
            }
          });
        }
        // Jobs are listed newest first, so history beyond the scan bound is not revisited.
        if (page.next_cursor === null || cursors.size + 1 >= maxScanPages) {
          return {
            events,
            updatedState: {
              startedAt,
              checkedAt: through,
              seen: pruneSeenEntries(seen.values(), {
                cutoff: through - overlapMs,
                maxEntries: maxSeen,
                onOverflow: () => {
                  throw createApiServiceError(
                    'Crustdata batch deduplication reached its saved limit.'
                  );
                }
              })
            }
          };
        }
        assertNewPageToken(cursors, page.next_cursor, () =>
          createApiServiceError('Crustdata repeated a batch cursor.')
        );
        cursor = page.next_cursor;
      }

      if (seen.size > maxSeen) {
        throw createApiServiceError('Crustdata batch deduplication reached its saved limit.');
      }
      // The runtime commits this continuation with its events; keep the time window and
      // all its deduplication markers until the last page succeeds.
      return {
        events,
        updatedState: {
          startedAt,
          checkedAt,
          seen: [...seen.values()],
          scan: { through, cursors: [...cursors] }
        }
      };
    }
  })
  .build();

export const batchFinished = SlateTrigger.create(spec, {
  key: 'batch_finished',
  name: 'Batch Finished',
  description: 'A Crustdata batch completed or failed.'
})
  .triggerGroup(batchEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['batchId', 'status', 'entity', 'action'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ({ input }) => ({
    type: `batch.${input.status}`,
    id: input.batchId,
    output: input
  }))
  .build();
