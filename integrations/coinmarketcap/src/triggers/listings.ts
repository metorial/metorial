import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const limit = 250;
const retainedIds = 1000;
const listingSchema = z.object({
  id: z.int().positive(),
  name: z.string().min(1),
  symbol: z.string().min(1),
  slug: z.string().min(1),
  dateAdded: z.iso.datetime({ offset: true })
});
const rowSchema = listingSchema.extend({ dateAdded: listingSchema.shape.dateAdded.nullish() });
const checkpointSchema = z.object({
  version: z.literal(1),
  oldestDate: z.number().nullable(),
  ids: z.array(z.int().positive()).max(retainedIds)
});
const eventId = (id: number) => `cryptocurrency.listed:${id}`;

export let cryptocurrencyListings = triggerGroup(spec, {
  key: 'cryptocurrency_listings',
  name: 'Cryptocurrency Listings',
  description: 'Checks the CoinMarketCap new listings feed for newly listed cryptocurrencies.',
  eventSchema: listingSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      if (ctx.config.environment === 'sandbox') {
        throw createApiServiceError(
          'New listing events require a production CoinMarketCap connection.'
        );
      }
      const previous = parseWithServiceError(
        checkpointSchema.nullable(),
        ctx.input.state,
        'The CoinMarketCap new listings checkpoint is invalid.'
      );
      const listings = parseWithServiceError(
        z.array(rowSchema).max(limit),
        await new Client({
          token: ctx.auth.token,
          environment: 'production'
        }).getCryptocurrencyListingsNew(limit),
        'CoinMarketCap returned invalid new listings.'
      );
      const current = new Map<number, z.infer<typeof listingSchema>>();
      for (const row of listings) {
        const { dateAdded } = row;
        if (dateAdded) current.set(row.id, { ...row, dateAdded });
      }
      if (!current.size && previous) return { events: [] };
      const dated = [...current.values()];
      const seen = new Set(previous?.ids);
      if (
        previous?.ids.length &&
        listings.length === limit &&
        !dated.some(row => seen.has(row.id))
      ) {
        ctx.warn({
          reason: 'coinmarketcap_new_listings_window_rolled_over',
          message: 'New listings may have rolled out of the 250-listing window between checks.'
        });
      }
      const events = previous
        ? dated
            .filter(
              row =>
                !seen.has(row.id) && Date.parse(row.dateAdded) >= (previous.oldestDate ?? 0)
            )
            .reverse()
            .map(payload => ({ payload, idempotencyKey: eventId(payload.id) }))
        : [];
      return {
        events,
        updatedState: {
          version: 1,
          oldestDate: dated.length
            ? Math.max(
                previous?.oldestDate ?? 0,
                Math.min(...dated.map(row => Date.parse(row.dateAdded)))
              )
            : null,
          ids: [...current.keys(), ...[...seen].filter(id => !current.has(id))].slice(
            0,
            retainedIds
          )
        }
      };
    }
  })
  .routingMatchers(async ctx =>
    ctx.config.environment === 'sandbox' ? [] : [{ environment: 'production' }]
  )
  .build();

export let cryptocurrencyListed = SlateTrigger.create(spec, {
  key: 'cryptocurrency_listed',
  name: 'Cryptocurrency Listed',
  description:
    'Triggers when a cryptocurrency is newly observed in CoinMarketCap’s new listings feed.'
})
  .triggerGroup(cryptocurrencyListings)
  .input(listingSchema)
  .output(listingSchema)
  .eventAttributes(['id', 'slug', 'symbol'])
  .matches(payload => listingSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'cryptocurrency.listed',
    id: eventId(input.id),
    output: input
  }))
  .build();
