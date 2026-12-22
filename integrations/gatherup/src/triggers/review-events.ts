import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { createClient } from '../lib/helpers';
import { spec } from '../spec';

const day = 86_400_000;
const id = z.union([z.string().min(1), z.number()]).transform(String);
const text = z.string().nullish();
const score = z.union([z.number(), z.string()]).nullish();

const feedbackRow = z.object({
  feedbackId: id,
  businessId: id.nullish(),
  rating: score,
  recommend: score,
  dateOfReview: text,
  authorName: text,
  authorEmail: text,
  body: text,
  jobId: score,
  customId: score,
  tags: text
});
const reviewRow = z.object({
  reviewId: id,
  businessId: id.nullish(),
  reviewType: text,
  reviewAuthor: text,
  reviewTime: text,
  reviewRating: score,
  reviewContent: text
});
const stateSchema = z.object({
  connection: z.string(),
  through: z.number(),
  seen: z.array(z.string())
});

const source = <T extends z.ZodType<Record<string, unknown>>>(options: {
  key: string;
  name: string;
  path: string;
  row: T;
  idField: string;
  lookbackDays: number;
}) =>
  triggerGroup(spec, { key: options.key, name: options.name, eventSchema: options.row })
    .routingMatchers(async ctx => [
      {
        connection: seenEntryKey(JSON.stringify([ctx.auth.clientId, ctx.config.agent ?? null]))
      }
    ])
    .polling({
      intervalSeconds: 900,
      pollEvents: async ctx => {
        const saved =
          ctx.input.state == null
            ? null
            : parseWithServiceError(
                stateSchema,
                ctx.input.state,
                'The saved GatherUp checkpoint is invalid.'
              );
        const connection = seenEntryKey(
          JSON.stringify([ctx.auth.clientId, ctx.config.agent ?? null])
        );
        // A replaced client starts a new baseline instead of failing every later poll.
        const state = saved?.connection === connection ? saved : null;
        const now = Date.now();
        const date = (at: number) => new Date(at).toISOString().slice(0, 10);
        const query = {
          from: date((state?.through ?? now) - options.lookbackDays * day),
          to: date(now + day)
        };
        const client = createClient(ctx);
        const previous = new Set(state?.seen);
        const current = new Set<string>();
        const events: { payload: z.output<T>; idempotencyKey: string }[] = [];
        const page = z.object({ pages: z.coerce.number(), data: z.array(options.row) });

        for (let number = 1; number <= 20; number++) {
          const response = parseWithServiceError(
            page,
            await client.listReceived(options.path, { ...query, page: number }),
            'GatherUp returned an invalid page.'
          );
          for (const item of response.data) {
            const itemId = String((item as Record<string, unknown>)[options.idField]);
            if (current.has(itemId)) continue;
            current.add(itemId);
            if (state && !previous.has(itemId))
              events.push({ idempotencyKey: itemId, payload: item });
          }
          if (number >= response.pages) {
            return {
              events,
              updatedState: { connection, through: now, seen: [...current] }
            };
          }
        }
        throw createApiServiceError('The GatherUp polling window exceeded the page limit.');
      }
    })
    .build();

export const feedbackEvents = source({
  key: 'feedback_events',
  name: 'Customer Feedback Events',
  path: '/v2/feedbacks/get',
  row: feedbackRow,
  idField: 'feedbackId',
  lookbackDays: 3
});

export const reviewEvents = source({
  key: 'review_events',
  name: 'Online Review Events',
  path: '/v2/online-reviews/get',
  row: reviewRow,
  idField: 'reviewId',
  lookbackDays: 14
});

export const feedbackReceived = SlateTrigger.create(spec, {
  key: 'feedback_received',
  name: 'Feedback Received',
  description: 'A customer left new first-party feedback.'
})
  .triggerGroup(feedbackEvents)
  .input(feedbackRow)
  .output(feedbackRow)
  .eventAttributes(['feedbackId', 'businessId', 'rating'])
  .matches(payload => feedbackRow.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'feedback.received',
    id: input.feedbackId,
    output: input
  }))
  .build();

export const onlineReviewReceived = SlateTrigger.create(spec, {
  key: 'online_review_received',
  name: 'Online Review Received',
  description: 'A new review from a third-party review site was collected.'
})
  .triggerGroup(reviewEvents)
  .input(reviewRow)
  .output(reviewRow)
  .eventAttributes(['reviewId', 'businessId', 'reviewType'])
  .matches(payload => reviewRow.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'online_review.received',
    id: input.reviewId,
    output: input
  }))
  .build();
