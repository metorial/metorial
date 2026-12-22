import { createHash } from 'node:crypto';
import {
  assertNewPageToken,
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const selectionSchema = z.object({
  collectionSlug: z
    .string()
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/)
    .describe('OpenSea collection slug. Use List Collections to find it.')
});
const seconds = z.number().int().nonnegative();
const kinds = z.enum(['sale', 'transfer', 'mint', 'listing', 'offer']);
const text = z.string().nullish();
const asset = z.object({ contract: text, identifier: text }).passthrough().nullish();
const rowSchema = z
  .object({
    event_type: z.string(),
    event_timestamp: seconds,
    chain: z.string().min(1),
    transaction: text,
    order_hash: text,
    order_type: text,
    transfer_type: text,
    nft: asset,
    asset,
    seller: text,
    buyer: text,
    from_address: text,
    to_address: text,
    maker: text,
    taker: text,
    quantity: z.number().nullish(),
    payment: z
      .object({ quantity: text, symbol: text, token_address: text })
      .passthrough()
      .nullish()
  })
  .passthrough();
const pageSchema = z.object({
  asset_events: z.array(rowSchema),
  next: z.string().min(1).nullish()
});
const outputSchema = z.object({
  collectionSlug: z.string(),
  eventTimestamp: seconds,
  chain: z.string(),
  contractAddress: text,
  tokenIdentifier: text,
  orderHash: text,
  transactionHash: text,
  fromAddress: text,
  toAddress: text,
  providerEvent: rowSchema
});
const eventSchema = outputSchema.extend({ kind: kinds, eventId: z.string() });
const stateSchema = z.object({
  collectionSlug: selectionSchema.shape.collectionSlug,
  from: seconds,
  until: seconds.optional(),
  next: z.string().min(1).optional()
});
const lagSeconds = 300;
const pageSize = 200;
const pollError = (message: string) =>
  createApiServiceError(message, { reason: 'opensea_collection_poll_failed' });

function classify(row: z.infer<typeof rowSchema>): z.infer<typeof kinds> | undefined {
  switch (row.event_type) {
    case 'sale':
    case 'listing':
      return row.event_type;
    case 'transfer':
      return row.transfer_type === 'mint' ? 'mint' : 'transfer';
    case 'mint':
      return 'mint';
    case 'offer':
    case 'item_offer':
    case 'trait_offer':
    case 'collection_offer':
      return 'offer';
    case 'order':
      if (row.order_type === 'listing') return 'listing';
      if (
        row.order_type &&
        ['item_offer', 'offer', 'trait_offer', 'collection_offer'].includes(row.order_type)
      )
        return 'offer';
  }
}

export const collectionEvents = triggerGroup(spec, {
  key: 'collection_events',
  name: 'Collection Activity',
  eventSchema,
  selectionSchema
})
  .routingMatchers(async ({ auth }) => [
    { credentialId: createHash('sha256').update(auth.token).digest('hex') }
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ({ auth, input }) => {
      const { collectionSlug } = parseWithServiceError(
        selectionSchema,
        input.selection,
        'Choose an OpenSea collection slug.'
      );
      const now = Math.floor(Date.now() / 1000);
      if (input.state == null) {
        return { events: [], updatedState: { collectionSlug, from: now + 1 } };
      }
      const state = parseWithServiceError(
        stateSchema,
        input.state,
        'Invalid OpenSea event checkpoint.'
      );
      if (
        state.collectionSlug !== collectionSlug ||
        (state.next !== undefined && state.until === undefined)
      ) {
        throw pollError(
          'The event checkpoint does not match the selected collection or scan.'
        );
      }
      const until = state.until ?? Math.min(now - lagSeconds, state.from + 3600);
      if (until <= state.from) return { events: [] };
      const api = new Client({ token: auth.token });
      const events = new Map<string, z.infer<typeof eventSchema>>();
      const cursors = new Set(state.next ? [state.next] : []);
      let next = state.next;
      for (let pageIndex = 0; pageIndex < 5; pageIndex++) {
        const page = parseWithServiceError(
          pageSchema,
          await api.getEventsByCollection(collectionSlug, {
            after: state.from - 1,
            before: until,
            limit: pageSize,
            next
          }),
          'OpenSea returned an invalid collection events page.'
        );
        for (const row of page.asset_events) {
          if (row.event_timestamp < state.from || row.event_timestamp >= until) continue;
          const kind = classify(row);
          if (!kind) continue;
          const nft = row.nft ?? row.asset;
          const fromAddress = row.from_address ?? row.seller ?? row.maker;
          const toAddress = row.to_address ?? row.buyer ?? row.taker;
          // REST does not expose a universal event ID or log index. Exclude mutable NFT metadata.
          const eventId = createHash('sha256')
            .update(
              JSON.stringify([
                collectionSlug,
                kind,
                row.chain,
                row.event_timestamp,
                row.transaction ?? null,
                row.order_hash ?? null,
                nft?.contract ?? null,
                nft?.identifier ?? null,
                fromAddress ?? null,
                toAddress ?? null,
                row.quantity ?? null,
                row.payment?.token_address ?? null,
                row.payment?.quantity ?? null
              ])
            )
            .digest('hex');
          events.set(eventId, {
            eventId,
            kind,
            collectionSlug,
            eventTimestamp: row.event_timestamp,
            chain: row.chain,
            contractAddress: nft?.contract,
            tokenIdentifier: nft?.identifier,
            orderHash: row.order_hash,
            transactionHash: row.transaction,
            fromAddress,
            toAddress,
            providerEvent: row
          });
        }
        assertNewPageToken(cursors, page.next, () =>
          pollError('OpenSea repeated an event cursor.')
        );
        next = page.next ?? undefined;
        if (!next) break;
      }
      return {
        events: [...events.values()].map(payload => ({
          payload,
          idempotencyKey: payload.eventId
        })),
        // Continue a large fixed window across invocations; advance its boundary only at the end.
        updatedState: next
          ? { collectionSlug, from: state.from, until, next }
          : { collectionSlug, from: until }
      };
    }
  })
  .build();

function collectionTrigger(kind: z.infer<typeof kinds>, name: string, description: string) {
  const input = eventSchema.extend({ kind: z.literal(kind) });
  return SlateTrigger.create(spec, { key: `collection_${kind}`, name, description })
    .triggerGroup(collectionEvents)
    .input(input)
    .output(outputSchema)
    .eventAttributes(['collectionSlug', 'chain', 'contractAddress', 'tokenIdentifier'])
    .matches(payload => input.safeParse(payload).success)
    .map(async ({ input: { eventId, kind, ...output } }) => ({
      id: eventId,
      type: `collection.${kind}`,
      output
    }))
    .build();
}

export const collectionTriggers = [
  collectionTrigger(
    'sale',
    'Collection Item Sold',
    'Occurs when OpenSea records a sale for the selected collection.'
  ),
  collectionTrigger(
    'transfer',
    'Collection Item Transferred',
    'Occurs when OpenSea records a non-mint transfer for the selected collection.'
  ),
  collectionTrigger(
    'mint',
    'Collection Item Minted',
    'Occurs when OpenSea records a mint for the selected collection.'
  ),
  collectionTrigger(
    'listing',
    'Collection Item Listed',
    'Occurs when OpenSea records a listing for the selected collection.'
  ),
  collectionTrigger(
    'offer',
    'Collection Offer Received',
    'Occurs when OpenSea records an item, collection, or trait offer for the selected collection.'
  )
];
