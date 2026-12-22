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

const collectionId = z
  .string()
  .regex(/^[A-Za-z0-9_-]+$/)
  .max(128);
const selectionSchema = z.object({
  collectionId: collectionId.describe(
    'RedCircle collection to watch. Find it with Manage Collections.'
  )
});
const timestamp = z.string().datetime({ offset: true });
const resultId = z.number().int().nonnegative();
const count = z.number().int().nonnegative();
const stateSchema = z.object({
  version: z.literal(1),
  collectionId,
  activatedAt: z.number().int().nonnegative(),
  lastCompleteAt: z.number().int().nonnegative(),
  seen: z.array(z.object({ id: resultId, endedAt: z.number().int().nonnegative() }))
});
const pageNumber = z.number().int().positive();
const identity = z.object({ id: collectionId, name: z.string() });
const ok = { request_info: z.object({ success: z.literal(true) }) };
const collectionPage = z.object({
  ...ok,
  current_page: pageNumber,
  total_pages: count,
  collections: z.array(identity)
});
const resultPage = z.object({
  ...ok,
  collection_id: collectionId,
  collection: identity,
  results: z.array(
    z.object({
      id: resultId,
      started_at: timestamp,
      ended_at: timestamp,
      expires_at: timestamp.optional(),
      requests_completed: count,
      requests_failed: count
    })
  )
});
const outputSchema = z.object({
  collectionId,
  collectionName: z.string(),
  resultSetId: resultId,
  startedAt: timestamp,
  endedAt: timestamp,
  expiresAt: timestamp.optional(),
  requestsCompleted: count,
  requestsFailed: count
});
const eventSchema = outputSchema.extend({ id: z.string() });
const retentionMs = 14 * 24 * 60 * 60 * 1000;
const eventBatchSize = 100;

export const collectionResults = triggerGroup(spec, {
  key: 'collection_results',
  name: 'RedCircle Collection Results',
  description: 'Watch completed runs of a selected collection.',
  selectionSchema,
  eventSchema
})
  .selectionOptions({
    collectionId: {
      list: async ctx => {
        const { pageToken, query } = ctx.input;
        const page =
          pageToken == null
            ? 1
            : parseWithServiceError(
                pageNumber,
                pageToken,
                'Invalid RedCircle collections page.'
              );
        const response = parseWithServiceError(
          collectionPage,
          await new Client(ctx.auth).listCollections({
            page,
            page_size: 25,
            ...(query ? { search_term: query } : {})
          }),
          'RedCircle returned an invalid collections page.'
        );
        if (response.current_page !== page)
          throw createApiServiceError('RedCircle returned an inconsistent collections page.');
        return {
          options: [
            ...new Map(
              response.collections.map(item => [
                item.id,
                { value: item.id, label: item.name || item.id }
              ])
            ).values()
          ],
          nextPageToken: page < response.total_pages ? page + 1 : null
        };
      }
    }
  })
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const selected = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a RedCircle collection.'
      );
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid RedCircle collection checkpoint.'
            );
      if (state && state.collectionId !== selected.collectionId)
        throw createApiServiceError(
          'This checkpoint belongs to a different RedCircle collection.'
        );

      const now = Date.now();
      const page = parseWithServiceError(
        resultPage,
        await new Client(ctx.auth).listResultSets(selected.collectionId),
        'RedCircle returned invalid collection results.'
      );
      if (
        page.collection_id !== selected.collectionId ||
        page.collection.id !== selected.collectionId
      )
        throw createApiServiceError('RedCircle returned results for a different collection.');

      if (!state)
        return {
          events: [],
          updatedState: {
            version: 1,
            ...selected,
            activatedAt: now,
            lastCompleteAt: now,
            seen: []
          }
        };
      const cutoff = now - retentionMs;
      if (state.lastCompleteAt < cutoff) ctx.warn('redcircle_result_retention_exceeded');
      const seen = new Map(
        state.seen.filter(entry => entry.endedAt >= cutoff).map(entry => [entry.id, entry])
      );
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let drained = true;
      // The endpoint returns the entire retained history, sorted by run rather than completion.
      // Track result IDs to accept late arrivals and commit only events sent in this batch.
      const ordered = page.results
        .map(result => ({ result, endedAt: Date.parse(result.ended_at) }))
        .sort((a, b) => a.endedAt - b.endedAt || a.result.id - b.result.id);
      for (const { result, endedAt } of ordered) {
        if (endedAt <= state.activatedAt || endedAt < cutoff || seen.has(result.id)) continue;
        if (events.length === eventBatchSize) {
          drained = false;
          break;
        }
        const id = `redcircle:${selected.collectionId}:${result.id}`;
        seen.set(result.id, { id: result.id, endedAt });
        events.push({
          idempotencyKey: id,
          payload: {
            id,
            collectionId: selected.collectionId,
            collectionName: page.collection.name,
            resultSetId: result.id,
            startedAt: result.started_at,
            endedAt: result.ended_at,
            expiresAt: result.expires_at,
            requestsCompleted: result.requests_completed,
            requestsFailed: result.requests_failed
          }
        });
      }
      return {
        events,
        updatedState: {
          ...state,
          lastCompleteAt: drained ? Math.max(now, state.lastCompleteAt) : state.lastCompleteAt,
          seen: [...seen.values()]
        }
      };
    }
  })
  .routingMatchers(async ({ auth }) => [
    {
      account: createHash('sha256')
        .update('redcircle:polling:')
        .update(auth.token)
        .digest('hex')
    }
  ])
  .build();

export const collectionCompleted = SlateTrigger.create(spec, {
  key: 'collection_completed',
  name: 'Collection Completed',
  description: 'A collection run completed and a result set is available.'
})
  .triggerGroup(collectionResults)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['collectionId', 'resultSetId'])
  .matches(input => eventSchema.safeParse(input).success)
  .map(async ({ input: { id, ...output } }) => ({ id, type: 'collection.completed', output }))
  .build();
