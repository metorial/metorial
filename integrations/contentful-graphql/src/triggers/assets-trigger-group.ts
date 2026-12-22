import { createApiServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { createGraphQLClient } from '../lib/helpers';
import { validateLocator } from '../lib/validation';
import { spec } from '../spec';
import {
  assetCollectionSchema,
  assetOutputSchema,
  assetPublishedEventSchema
} from './event-schemas';

const pageLimit = 1000;
const visibilityDelayMs = 60_000;
const maxWindowMs = 60 * 60_000;
const maxWindowQueries = 4;
const selectionSchema = z.object({
  spaceId: z.string().min(1).max(256).describe('Space ID authorized by the delivery key.'),
  environmentId: z
    .string()
    .min(1)
    .max(256)
    .optional()
    .describe('Environment ID, not an alias. Defaults to the connection environment.')
});
const checkpointTime = z.number().int().min(0).max(8_640_000_000_000_000);
const stateSchema = z
  .object({
    version: z.literal(1),
    spaceId: z.string(),
    environmentId: z.string(),
    region: z.enum(['us', 'eu']),
    nextFrom: checkpointTime,
    retryUntil: checkpointTime.optional()
  })
  .refine(
    ({ nextFrom, retryUntil }) =>
      retryUntil === undefined ||
      (retryUntil > nextFrom && retryUntil - nextFrom <= maxWindowMs)
  );

// https://www.contentful.com/developers/docs/references/graphql/collection-fields/
// https://www.contentful.com/developers/changelog/number-and-date-comparison-filters-for-sys-properties/
const query = `
  query PublishedAssets($from: DateTime!, $until: DateTime!, $limit: Int!) {
    assetCollection(
      preview: false
      skip: 0
      limit: $limit
      where: {sys: {publishedAt_gte: $from, publishedAt_lt: $until}}
    ) {
      skip
      limit
      total
      items { sys { id spaceId environmentId publishedAt } }
    }
  }
`;

const getAssetPage = async (
  client: ReturnType<typeof createGraphQLClient>,
  from: number,
  until: number
) => {
  const response = await client.query(
    query,
    {
      from: new Date(from).toISOString(),
      until: new Date(until).toISOString(),
      limit: pageLimit
    },
    'PublishedAssets'
  );
  if (response.errors !== undefined)
    throw createApiServiceError(
      'Contentful did not return a complete asset query. Check the delivery key and selected environment.',
      { reason: 'incomplete_asset_query' }
    );

  const parsed = assetCollectionSchema.safeParse(response.data);
  if (!parsed.success)
    throw createApiServiceError('Contentful returned an invalid asset collection.', {
      reason: 'invalid_response'
    });
  const page = parsed.data.assetCollection;
  if (
    page.skip !== 0 ||
    page.limit !== pageLimit ||
    page.items.length !== Math.min(page.total, pageLimit)
  )
    throw createApiServiceError('Contentful returned inconsistent asset collection counts.', {
      reason: 'invalid_response'
    });
  return page;
};

const eventId = (event: z.infer<typeof assetPublishedEventSchema>) =>
  JSON.stringify([
    event.region,
    event.spaceId,
    event.environmentId,
    event.assetId,
    event.publishedAt
  ]);

export const assetEvents = triggerGroup(spec, {
  key: 'asset_events',
  name: 'Asset Events',
  description: 'Watch published assets in one Contentful space and environment.',
  selectionSchema,
  eventSchema: assetPublishedEventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const selected = selectionSchema.safeParse(ctx.input.selection);
      if (!selected.success)
        throw createApiServiceError(
          'Select the space and environment to watch for asset publications.',
          { reason: 'invalid_selection' }
        );
      const spaceId = validateLocator(selected.data.spaceId, 'space');
      const environmentId = validateLocator(
        selected.data.environmentId ?? ctx.config.environmentId ?? 'master',
        'environment'
      );
      const region = ctx.config.region ?? 'us';
      const scope = { spaceId, environmentId, region };
      const client = createGraphQLClient(ctx.config, { token: ctx.auth.token }, scope);
      const now = Date.now();
      if (ctx.input.state === null)
        return { events: [], updatedState: { version: 1, ...scope, nextFrom: now } };

      const saved = stateSchema.safeParse(ctx.input.state);
      if (
        !saved.success ||
        saved.data.spaceId !== spaceId ||
        saved.data.environmentId !== environmentId ||
        saved.data.region !== region
      )
        throw createApiServiceError(
          'The asset checkpoint does not match the selected space, environment and region.',
          { reason: 'invalid_poll_state' }
        );

      const from = saved.data.nextFrom;
      let until = Math.min(
        now - visibilityDelayMs,
        saved.data.retryUntil ?? from + maxWindowMs
      );
      if (until <= from) return { events: [] };
      // Changing assets can shift offsets across requests; require one complete page.
      let page = await getAssetPage(client, from, until);
      for (let queries = 1; page.total > pageLimit; queries++) {
        const width = until - from;
        if (width <= 1)
          throw createApiServiceError(
            'More than 1,000 assets share a one-millisecond publication window. The checkpoint was not advanced. If this persists, recreate the callback to resume from the current time without replaying missed publications.',
            { reason: 'asset_window_limit' }
          );
        until = from + Math.floor(width / 2);
        if (queries === maxWindowQueries)
          return {
            events: [],
            updatedState: { ...saved.data, retryUntil: until }
          };
        page = await getAssetPage(client, from, until);
      }
      const seen = new Set<string>();
      const events = page.items.map(({ sys }) => {
        const time = Date.parse(sys.publishedAt);
        if (
          sys.spaceId !== spaceId ||
          sys.environmentId !== environmentId ||
          !Number.isFinite(time) ||
          time < from ||
          time >= until ||
          seen.has(sys.id)
        )
          throw createApiServiceError(
            'Contentful returned a duplicate or an asset outside the selected space, environment or publication window. Use an environment ID, not an alias.',
            { reason: 'asset_window_drift' }
          );
        seen.add(sys.id);
        const payload = {
          kind: 'asset.published' as const,
          ...scope,
          assetId: sys.id,
          publishedAt: sys.publishedAt
        };
        return { payload, idempotencyKey: eventId(payload) };
      });
      return { events, updatedState: { version: 1, ...scope, nextFrom: until } };
    }
  })
  // The selected space is available to the poller, which delivers to its own connection.
  .routingMatchers(async ({ config }) => [
    { region: config.region ?? 'us', environmentId: config.environmentId ?? 'master' }
  ])
  .build();

export const assetPublished = SlateTrigger.create(spec, {
  key: 'asset_published',
  name: 'Asset Published',
  description: 'Receive the latest publication observed for a published Contentful asset.'
})
  .triggerGroup(assetEvents)
  .input(assetPublishedEventSchema)
  .output(assetOutputSchema)
  .eventAttributes(['assetId', 'spaceId', 'environmentId'])
  .matches(payload => assetPublishedEventSchema.safeParse(payload).success)
  .map(async ({ input }) => {
    const { assetId, spaceId, environmentId, publishedAt } = input;
    return {
      type: input.kind,
      id: eventId(input),
      output: { assetId, spaceId, environmentId, publishedAt }
    };
  })
  .build();
