import { parseWithServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { CoinrankingClient } from '../lib/client';
import { spec } from '../spec';

const limit = 100;
const retainedIds = 1000;
const outputSchema = z.object({
  uuid: z.string().min(1),
  symbol: z.string().min(1),
  name: z.string().min(1),
  listedAt: z.int().positive().describe('When Coinranking listed the coin, in Unix seconds.'),
  coinrankingUrl: z.url().nullish()
});
const rowSchema = outputSchema.extend({ listedAt: z.int().nonnegative().nullable() });
const checkpointSchema = z.object({
  version: z.literal(1),
  activatedAt: z.int().nonnegative(),
  ids: z.array(z.string().min(1)).max(retainedIds)
});
const eventId = (uuid: string) => `coin.listed:${uuid}`;

export let coinListings = triggerGroup(spec, {
  key: 'coin_listings',
  name: 'Coin Listings',
  description: 'Checks Coinranking’s newest tier 1 and 2 coin listings.',
  eventSchema: outputSchema
})
  .polling({
    intervalSeconds: 1800,
    pollEvents: async ctx => {
      const previous = parseWithServiceError(
        checkpointSchema.nullable(),
        ctx.input.state,
        'The Coinranking listing checkpoint is invalid.'
      );
      const activatedAt = previous?.activatedAt ?? Math.floor(Date.now() / 1000);
      const result = await new CoinrankingClient({ token: ctx.auth.token }).listCoins({
        tiers: ['1', '2'],
        orderBy: 'listedAt',
        orderDirection: 'desc',
        limit
      });
      const listings = parseWithServiceError(
        z.array(rowSchema).max(limit),
        result.data.coins,
        'Coinranking returned invalid listing records.'
      );
      const current = new Map<string, z.infer<typeof outputSchema>>();
      for (const row of listings) {
        const { listedAt } = row;
        if (listedAt) current.set(row.uuid, { ...row, listedAt });
      }
      if (!current.size && previous) return { events: [] };
      const seen = new Set(previous?.ids);
      if (
        previous?.ids.length &&
        listings.length === limit &&
        ![...current.keys()].some(uuid => seen.has(uuid))
      ) {
        ctx.warn({
          reason: 'coinranking_listings_window_rolled_over',
          message: 'New coins may have rolled out of the 100-listing window between checks.'
        });
      }

      const events = [];
      if (previous) {
        for (const row of [...current.values()].reverse()) {
          if (row.listedAt < activatedAt || seen.has(row.uuid)) continue;
          events.push({
            payload: row,
            idempotencyKey: eventId(row.uuid)
          });
        }
      }
      return {
        events,
        updatedState: {
          version: 1,
          activatedAt,
          ids: [...current.keys(), ...[...seen].filter(id => !current.has(id))].slice(
            0,
            retainedIds
          )
        }
      };
    }
  })
  .routingMatchers(async () => [{ catalog: 'coinranking' }])
  .build();

export let coinListed = SlateTrigger.create(spec, {
  key: 'coin_listed',
  name: 'Coin Listed',
  description: 'Triggers for a new tier 1 or 2 coin listing in the Coinranking catalog.'
})
  .triggerGroup(coinListings)
  .input(outputSchema)
  .output(outputSchema)
  .eventAttributes(['uuid', 'symbol'])
  .matches(payload => outputSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'coin.listed',
    id: eventId(input.uuid),
    output: input
  }))
  .build();
