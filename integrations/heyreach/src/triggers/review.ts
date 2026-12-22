import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const id = z.number().int().positive();
const outputSchema = z.object({
  id,
  draftId: id,
  campaignId: id,
  linkedInAccountId: id,
  leadId: z.string().min(1),
  stepType: z.enum(['AI_CONNECTION_REQUEST', 'AI_MESSAGE']),
  createdAt: z.iso.datetime({ offset: true }),
  dueAt: z.iso.datetime({ offset: true }).nullable(),
  reviewFlags: z.array(z.string())
});
const rowSchema = outputSchema.extend({
  kind: z.literal('AiMessageReview'),
  status: z.literal('Open')
});
const pageSchema = z.object({
  totalCount: z.number().int().nonnegative(),
  items: z.array(rowSchema).max(100)
});
const stateSchema = z.object({
  through: z.number().int().nonnegative(),
  seen: z.array(z.tuple([id, z.number()])).max(1_000)
});
const overlap = 30 * 60_000;

export let reviewTasks = triggerGroup(spec, {
  key: 'review_tasks',
  name: 'AI Review Tasks',
  description: 'Watch new AI drafts that are still open for review.',
  eventSchema: outputSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved HeyReach review checkpoint is invalid.'
            );
      let through = Date.now();
      if (state && through <= state.through) return { events: [] };
      let from = (state?.through ?? through) - overlap;
      let client = new Client(ctx.auth);
      let seen = new Map(state?.seen);
      let scanned = new Set<number>();
      let events: { payload: z.infer<typeof outputSchema>; idempotencyKey: string }[] = [];
      let total: number | undefined;
      for (let page = 0; page < 10; page++) {
        let response = parseWithServiceError(
          pageSchema,
          await client.listOpenMessageTasks(page),
          'HeyReach returned an invalid review-task page.'
        );
        total ??= response.totalCount;
        if (total > 1_000)
          throw createApiServiceError(
            'The HeyReach open review queue exceeded the page limit.'
          );
        if (
          total !== response.totalCount ||
          response.items.length !== Math.min(100, total - scanned.size)
        )
          throw createApiServiceError('The HeyReach review queue changed while paging.');
        for (let { kind: _kind, status: _status, ...payload } of response.items) {
          if (scanned.has(payload.id))
            throw createApiServiceError('HeyReach repeated a review task while paging.');
          scanned.add(payload.id);
          let at = Date.parse(payload.createdAt);
          if (at < from || at >= through || seen.has(payload.id)) continue;
          seen.set(payload.id, at);
          if (state) events.push({ payload, idempotencyKey: String(payload.id) });
        }
        if (scanned.size === total) {
          let retained = [...seen].filter(([, at]) => at >= through - overlap);
          if (retained.length > 1_000)
            throw createApiServiceError(
              'The HeyReach review window exceeded its deduplication limit.'
            );
          return { events, updatedState: { through, seen: retained } };
        }
      }
      throw createApiServiceError('The HeyReach open review queue exceeded the page limit.');
    }
  })
  .build();

export let aiDraftAwaitingReview = SlateTrigger.create(spec, {
  key: 'ai_draft_awaiting_review',
  name: 'AI Draft Awaiting Review'
})
  .triggerGroup(reviewTasks)
  .input(outputSchema)
  .output(outputSchema)
  .eventAttributes(['id', 'campaignId', 'linkedInAccountId', 'leadId', 'stepType'])
  .matches(payload => outputSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'ai_draft.awaiting_review',
    id: String(input.id),
    output: input
  }))
  .build();
