import { createHash } from 'node:crypto';
import {
  assertNewPageToken,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { AnthropicClient } from '../lib/client';
import { anthropicServiceError } from '../lib/errors';
import { spec } from '../spec';

const OVERLAP_MS = 30 * 60 * 1000;
const MAX_PROCESSING_MS = 24 * 60 * 60 * 1000;
const MAX_PAGES = 10;
const PAGE_SIZE = 1000;
const MAX_SEEN = 1000;
const timestamp = z.iso.datetime({ offset: true });
const count = z.number().int().nonnegative();
const counts = z.object({
  processing: count,
  succeeded: count,
  errored: count,
  canceled: count,
  expired: count
});
const outputSchema = z.object({
  batchId: z.string().min(1),
  processingStatus: z.literal('ended'),
  createdAt: timestamp,
  endedAt: timestamp,
  requestCounts: counts
});
const batchList = z.object({
  data: z
    .array(
      z.object({
        type: z.literal('message_batch'),
        id: z.string().min(1),
        processing_status: z.enum(['in_progress', 'canceling', 'ended']),
        created_at: timestamp,
        ended_at: timestamp.nullable(),
        request_counts: counts
      })
    )
    .max(PAGE_SIZE),
  has_more: z.boolean(),
  last_id: z.string().min(1).nullish()
});
const savedState = z.object({
  scope: z.string(),
  startedAt: z.number().int(),
  checkpoint: z.number().int(),
  seen: z.array(seenEntrySchema).max(MAX_SEEN)
});
const identity = (token: string) => ({
  // The list is scoped to the key's workspace; this API does not expose the workspace ID.
  credentialScope: createHash('sha256').update(token).digest('base64url')
});
const eventId = (batchId: string) => `${batchId}:ended`;
const isAdminKey = (token: string) => token.startsWith('sk-ant-admin');

export const messageBatchEvents = triggerGroup(spec, {
  key: 'message_batch_events',
  name: 'Message Batch Events',
  description: 'Watch for message batches that finish processing in the connected workspace.',
  eventSchema: outputSchema
})
  .routingMatchers(async ctx => (isAdminKey(ctx.auth.token) ? [] : [identity(ctx.auth.token)]))
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      if (isAdminKey(ctx.auth.token)) return { events: [] };
      const client = new AnthropicClient({
        token: ctx.auth.token,
        apiVersion: ctx.config.apiVersion
      });
      const scope = identity(ctx.auth.token).credentialScope;
      const now = Date.now();
      const saved = savedState.safeParse(ctx.input.state);
      if (ctx.input.state != null && !saved.success) {
        throw anthropicServiceError('The saved message batch polling state is invalid.');
      }
      const previous = saved.success && saved.data.scope === scope ? saved.data : undefined;
      const startedAt = previous?.startedAt ?? now;
      const checkpoint = Math.max(previous?.checkpoint ?? now, now);
      const cutoff = Math.max(startedAt, (previous?.checkpoint ?? now) - OVERLAP_MS);
      const oldestCreation = cutoff - MAX_PROCESSING_MS;
      const seen = new Map((previous?.seen ?? []).map(entry => [entry.key, entry]));
      const tokens = new Set<string>();
      const events: { payload: z.infer<typeof outputSchema>; idempotencyKey: string }[] = [];
      let afterId: string | undefined;

      for (let i = 0; i < MAX_PAGES; i++) {
        const page = batchList.safeParse(
          await client.readMessageBatchPage(PAGE_SIZE, afterId)
        );
        if (!page.success)
          throw anthropicServiceError('Anthropic returned an invalid message batch page.');
        for (const batch of page.data.data) {
          if (batch.processing_status !== 'ended') continue;
          if (!batch.ended_at)
            throw anthropicServiceError('A finished message batch is missing its end time.');
          const endedAt = Date.parse(batch.ended_at);
          if (endedAt <= cutoff || endedAt > now) continue;
          const idempotencyKey = eventId(batch.id);
          const key = seenEntryKey(idempotencyKey);
          if (seen.has(key)) continue;
          seen.set(key, { key, at: endedAt });
          events.push({
            idempotencyKey,
            payload: {
              batchId: batch.id,
              processingStatus: 'ended',
              createdAt: batch.created_at,
              endedAt: batch.ended_at,
              requestCounts: batch.request_counts
            }
          });
        }

        const last = page.data.data.at(-1);
        // Anthropic sorts newest-created first and expires processing after 24 hours.
        if (!page.data.has_more || (last && Date.parse(last.created_at) < oldestCreation)) {
          return {
            events,
            updatedState: {
              scope,
              startedAt,
              checkpoint,
              seen: pruneSeenEntries(seen.values(), {
                cutoff: checkpoint - OVERLAP_MS,
                maxEntries: MAX_SEEN
              })
            }
          };
        }
        afterId = page.data.last_id ?? last?.id;
        if (!afterId)
          throw anthropicServiceError('Anthropic did not return a message batch cursor.');
        assertNewPageToken(tokens, afterId, () =>
          anthropicServiceError('Anthropic repeated a message batch cursor.')
        );
      }

      ctx.warn('anthropic_batch_poll_page_limit');
      throw anthropicServiceError(
        'Too many message batches to scan without missing completions.'
      );
    }
  })
  .build();

export const messageBatchEnded = SlateTrigger.create(spec, {
  key: 'message_batch_ended',
  name: 'Message Batch Ended',
  description:
    'A message batch finished processing. The request counts show the individual outcomes.'
})
  .triggerGroup(messageBatchEvents)
  .input(outputSchema)
  .output(outputSchema)
  .eventAttributes(['batchId'])
  .matches(value => outputSchema.safeParse(value).success)
  .map(async ctx => ({
    type: 'message_batch.ended',
    id: eventId(ctx.input.batchId),
    output: ctx.input
  }))
  .build();
