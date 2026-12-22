import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { ContentClient, providerId, providerList } from '../lib/client';
import { spec } from '../spec';

const grace = 7 * 24 * 60 * 60_000;
const outputSchema = z.object({
  reviewId: z.string().describe('Tripadvisor review ID'),
  locationId: z.string().describe('Tripadvisor location ID'),
  publishedDate: z.string().describe('Publication timestamp'),
  rating: z.number().nullable().describe('Rating from 1 to 5'),
  title: z.string().nullable().describe('Review title'),
  text: z.string().nullable().describe('Review text'),
  url: z.string().nullable().describe('Link to the review'),
  language: z.string().nullable().describe('Review language'),
  username: z.string().nullable().describe('Reviewer username')
});
const selectionSchema = z.object({
  locationIds: z
    .array(z.string().trim().min(1))
    .min(1)
    .max(20)
    .describe(
      'Tripadvisor location IDs to watch for new reviews. Find them with search_locations.'
    )
});
const stateSchema = z.object({
  locations: z.record(z.string(), z.object({ start: z.number(), seen: z.array(z.string()) }))
});

let text = (value: unknown) => (typeof value === 'string' && value ? value : null);

export let reviewEvents = triggerGroup(spec, {
  key: 'review_events',
  name: 'Review Events',
  eventSchema: outputSchema,
  selectionSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let selection = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select between 1 and 20 Tripadvisor location IDs to watch for new reviews.'
      );
      let locationIds = [...new Set(selection.locationIds)];
      let previous =
        ctx.input.state == null
          ? {}
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved Tripadvisor review checkpoint is invalid.'
            ).locations;
      let client = new ContentClient({
        token: ctx.auth.token,
        language: ctx.config.language
      });
      let locations: z.infer<typeof stateSchema>['locations'] = {};
      let events: { payload: z.infer<typeof outputSchema>; idempotencyKey: string }[] = [];
      for (let locationId of locationIds) {
        let response = await client.getLocationReviews(locationId);
        let reviews = providerList(response?.data);
        let known = previous[locationId];
        let start = known?.start ?? Date.now();
        let seen = new Set(known?.seen);
        for (let review of [...reviews].reverse()) {
          let reviewId = providerId(review?.id);
          if (seen.has(reviewId)) continue;
          seen.add(reviewId);
          let publishedDate = text(review.published_date);
          if (!known || !publishedDate || Date.parse(publishedDate) < start - grace) continue;
          events.push({
            idempotencyKey: `${locationId}:${reviewId}`,
            payload: {
              reviewId,
              locationId,
              publishedDate,
              rating: typeof review.rating === 'number' ? review.rating : null,
              title: text(review.title),
              text: text(review.text),
              url: text(review.url),
              language: text(review.lang),
              username: text(review.user?.username)
            }
          });
        }
        locations[locationId] = { start, seen: [...seen].slice(-100) };
      }
      return { events, updatedState: { locations } };
    }
  })
  .build();

export let reviewPublished = SlateTrigger.create(spec, {
  key: 'review_published',
  name: 'New Review',
  description: 'Triggers when a new review is published for a watched location.'
})
  .triggerGroup(reviewEvents)
  .input(outputSchema)
  .output(outputSchema)
  .eventAttributes(['locationId', 'rating'])
  .matches(payload => outputSchema.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'review.published', id: input.reviewId, output: input }))
  .build();
