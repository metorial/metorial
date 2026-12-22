import { parseWithServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { GumroadClient } from '../lib/client';
import { gumroadServiceError } from '../lib/errors';
import { gumroadActionScopes } from '../lib/scopes';
import { spec } from '../spec';

const id = z.string().min(1).max(256);
const cursor = z.string().min(1).max(2048);
const time = z.iso.datetime({ offset: true });
const user = z.object({ id: id.optional(), user_id: id.optional() });
const sale = z.object({
  id,
  seller_id: id,
  product_id: id,
  product_name: z.string(),
  price: z.number().int(),
  currency: z.string().min(1),
  created_at: time
});
const page = z.object({
  sales: z.array(sale).max(100),
  nextPageKey: cursor.nullish(),
  nextPageUrl: z.string().nullish()
});
const output = z.object({
  saleId: id,
  sellerId: id,
  productId: id,
  productName: z.string(),
  priceCents: z.number().int(),
  currency: z.string(),
  createdAt: time
});
const state = z.object({
  sellerId: id,
  start: z.number().int().nonnegative(),
  pending: z.object({ end: z.number().int().positive(), cursor }).optional()
});
const sellerIdentity = async (client: GumroadClient) => {
  const profile = parseWithServiceError(
    user,
    await client.getUser(),
    'Gumroad returned an invalid user.'
  );
  // Sales carry user_id as seller_id; id is a different public identifier.
  const sellerId = profile.user_id ?? profile.id;
  if (!sellerId) throw gumroadServiceError('Gumroad did not return a seller ID.');
  return sellerId;
};
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const dayMs = 86_400_000;

export const saleEvents = triggerGroup(spec, {
  key: 'sale_events',
  name: 'Sale Events',
  eventSchema: output
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const client = new GumroadClient(ctx.auth);
      const sellerId = await sellerIdentity(client);
      if (ctx.input.state === null)
        return { events: [], updatedState: { sellerId, start: Date.now() } };
      const saved = parseWithServiceError(state, ctx.input.state, 'Invalid sale checkpoint.');
      if (saved.sellerId !== sellerId)
        throw gumroadServiceError('The sale checkpoint belongs to a different seller.');
      const end = saved.pending?.end ?? Math.min(Date.now() - 300_000, saved.start + dayMs);
      if (end <= saved.start) {
        if (saved.pending) throw gumroadServiceError('Invalid pending sale window.');
        return { events: [] };
      }
      const events = new Map<
        string,
        { payload: z.infer<typeof output>; idempotencyKey: string }
      >();
      const seenCursors = new Set([saved.pending?.cursor]);
      let next = saved.pending?.cursor;
      for (let n = 0; n < 5; n++) {
        const result = parseWithServiceError(
          page,
          await client.listSales({
            // Gumroad accepts calendar dates only. Pad the bounds and filter timestamps locally.
            after: day(saved.start - dayMs),
            before: day(end + dayMs),
            pageKey: next
          }),
          'Gumroad returned an invalid sales page.'
        );
        for (const item of result.sales) {
          if (item.seller_id !== sellerId)
            throw gumroadServiceError('A sales page belongs to a different seller.');
          const created = Date.parse(item.created_at);
          if (created < saved.start || created >= end) continue;
          const eventId = JSON.stringify([sellerId, item.id]);
          events.set(eventId, {
            idempotencyKey: eventId,
            payload: {
              sellerId,
              saleId: item.id,
              productId: item.product_id,
              productName: item.product_name,
              priceCents: item.price,
              currency: item.currency,
              createdAt: item.created_at
            }
          });
        }
        next = result.nextPageKey ?? undefined;
        if (!next) {
          if (result.nextPageUrl)
            throw gumroadServiceError('Gumroad did not return the next sales cursor.');
          break;
        }
        if (seenCursors.has(next))
          throw gumroadServiceError('Gumroad did not advance the sales cursor.');
        seenCursors.add(next);
      }
      return {
        events: [...events.values()],
        updatedState: next
          ? { ...saved, pending: { end, cursor: next } }
          : { sellerId, start: end }
      };
    }
  })
  .routingMatchers(async ctx => [
    { sellerId: await sellerIdentity(new GumroadClient(ctx.auth)) }
  ])
  .build();

export const saleCreated = SlateTrigger.create(spec, {
  key: 'sale_created',
  name: 'Sale Created',
  description: 'A new successful sale appeared for the connected Gumroad seller.'
})
  .triggerGroup(saleEvents)
  .scopes(gumroadActionScopes.viewSales)
  .input(output)
  .output(output)
  .eventAttributes(['saleId', 'sellerId', 'productId', 'currency'])
  .matches(payload => output.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'sale.created',
    id: JSON.stringify([input.sellerId, input.saleId]),
    output: input
  }))
  .build();
