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

const hour = 3_600_000;
const text = z.string().nullish();
const row = z.object({
  id: z.string().min(1),
  customerId: text,
  email: text,
  firstName: text,
  lastName: text,
  companyName: text,
  campaignId: text,
  campaignName: text,
  createdDate: z.string().min(1),
  metricsType: text,
  score: z.number().nullish(),
  comment: text,
  ratingCategory: text,
  channel: text,
  isSubmitted: z.boolean().nullish()
});
const stateSchema = z.object({
  through: z.number(),
  seen: z.array(z.string())
});

export const feedbackEvents = triggerGroup(spec, {
  key: 'feedback_events',
  name: 'Survey Feedback Events',
  eventSchema: row
})
  .routingMatchers(async ctx => [
    { connection: seenEntryKey(ctx.auth.refreshToken ?? ctx.auth.token) }
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved Retently feedback checkpoint is invalid.'
            );
      const now = Date.now();
      const startDate = new Date((state?.through ?? now) - 24 * hour).toISOString();
      const client = new Client(ctx.auth.token);
      const previous = new Set(state?.seen);
      const current = new Set<string>();
      const events: { payload: z.infer<typeof row>; idempotencyKey: string }[] = [];

      for (let page = 1; page <= 10; page++) {
        const response = parseWithServiceError(
          z.object({ pages: z.number().nullish(), responses: z.array(z.unknown()) }),
          await client.getFeedback({ page, limit: 1000, sort: '-createdDate', startDate }),
          'Retently returned an invalid feedback page.'
        );
        for (const value of response.responses) {
          const parsed = row.safeParse(value);
          if (!parsed.success) {
            ctx.warn('retently_feedback_skipped');
            continue;
          }
          const item = parsed.data;
          if (item.isSubmitted === false || current.has(item.id)) continue;
          current.add(item.id);
          if (state && !previous.has(item.id))
            events.push({ idempotencyKey: item.id, payload: item });
        }
        if (page >= (response.pages ?? 1) || response.responses.length === 0)
          return { events, updatedState: { through: now, seen: [...current] } };
      }
      throw createApiServiceError('The Retently feedback window exceeded the page limit.');
    }
  })
  .build();

export const feedbackReceived = SlateTrigger.create(spec, {
  key: 'feedback_received',
  name: 'Survey Response Received',
  description: 'A customer submitted a new survey response.'
})
  .triggerGroup(feedbackEvents)
  .input(row)
  .output(row)
  .eventAttributes(['campaignId', 'score', 'metricsType'])
  .matches(payload => row.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'feedback.received', id: input.id, output: input }))
  .build();
