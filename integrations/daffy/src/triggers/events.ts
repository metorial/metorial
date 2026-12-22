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

const maxPages = 40;
const donationRow = z.object({
  id: z.number(),
  amount: z.number().nullish(),
  status: z.string(),
  note: z.string().nullish(),
  created_at: z.string(),
  non_profit: z.object({ ein: z.string().nullish(), name: z.string().nullish() }).nullish()
});
const giftRow = z.object({
  code: z.string().min(1),
  name: z.string().nullish(),
  amount: z.number().nullish(),
  status: z.string(),
  ein: z.string().nullish(),
  url: z.string().nullish(),
  updated_at: z.string().nullish()
});
const pageOf = <T extends z.ZodType>(row: T) =>
  z.object({
    items: z.array(row.nullable().catch(null)),
    meta: z.object({ last: z.number() })
  });
const donation = z.object({
  donationId: z.number(),
  amount: z.number().nullable(),
  status: z.string(),
  note: z.string().nullable(),
  createdAt: z.string(),
  nonProfitName: z.string().nullable(),
  nonProfitEin: z.string().nullable()
});
const gift = z.object({
  giftCode: z.string(),
  recipientName: z.string().nullable(),
  amount: z.number().nullable(),
  status: z.string(),
  nonProfitEin: z.string().nullable(),
  url: z.string().nullable(),
  updatedAt: z.string().nullable()
});
const eventSchema = z.discriminatedUnion('kind', [
  donation.extend({ kind: z.literal('donation') }),
  gift.extend({ kind: z.literal('gift') })
]);
const stateSchema = z.object({
  accountId: z.number(),
  donationIds: z.array(z.number()),
  gifts: z.array(z.tuple([z.string(), z.string()]))
});

// Daffy documents no sort order or date filter, so a long history is read from both ends.
const readAll = async <T>(
  read: (page: number) => Promise<unknown>,
  schema: z.ZodType<{ items: (T | null)[]; meta: { last: number } }>,
  warn: (message: string) => void
) => {
  const items: T[] = [];
  let page = 1;
  for (let count = 1; count <= maxPages; count++) {
    const result = parseWithServiceError(
      schema,
      await read(page),
      'Daffy returned an invalid list page.'
    );
    for (const item of result.items) {
      if (item === null) warn('daffy_row_skipped');
      else items.push(item);
    }
    if (page >= result.meta.last) return items;
    page =
      count === maxPages / 2
        ? Math.max(page + 1, result.meta.last - maxPages / 2 + 1)
        : page + 1;
  }
  warn('daffy_history_page_limit');
  return items;
};

export const givingActivity = triggerGroup(spec, {
  key: 'giving_activity',
  name: 'Giving Activity',
  eventSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved Daffy checkpoint is invalid.'
            );
      const client = new Client(ctx.auth);
      // A key for another account starts a new baseline; a replaced key does not.
      const { id: accountId } = parseWithServiceError(
        z.object({ id: z.number() }),
        await client.getMe(),
        'Daffy returned an invalid account.'
      );
      const state = saved?.accountId === accountId ? saved : null;
      const warn = (message: string) => ctx.warn(message);
      const donations = await readAll(
        page => client.getDonations(page),
        pageOf(donationRow),
        warn
      );
      const gifts = await readAll(page => client.getGifts(page), pageOf(giftRow), warn);
      const knownDonations = new Set(state?.donationIds);
      const knownGifts = new Map(state?.gifts);
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      for (const row of state ? donations : []) {
        if (knownDonations.has(row.id)) continue;
        knownDonations.add(row.id);
        events.push({
          idempotencyKey: `donation:${row.id}`,
          payload: {
            kind: 'donation',
            donationId: row.id,
            amount: row.amount ?? null,
            status: row.status,
            note: row.note ?? null,
            createdAt: row.created_at,
            nonProfitName: row.non_profit?.name ?? null,
            nonProfitEin: row.non_profit?.ein ?? null
          }
        });
      }
      for (const row of state ? gifts : []) {
        const previous = knownGifts.get(row.code);
        if (row.status === 'new' || previous === row.status) continue;
        knownGifts.set(row.code, row.status);
        events.push({
          idempotencyKey: `gift:${row.code}:${row.status}`,
          payload: {
            kind: 'gift',
            giftCode: row.code,
            recipientName: row.name ?? null,
            amount: row.amount ?? null,
            status: row.status,
            nonProfitEin: row.ein ?? null,
            url: row.url ?? null,
            updatedAt: row.updated_at ?? null
          }
        });
      }
      return {
        events,
        updatedState: {
          accountId,
          donationIds: [...new Set([...knownDonations, ...donations.map(row => row.id)])],
          gifts: [
            ...new Map([...knownGifts, ...gifts.map(row => [row.code, row.status] as const)])
          ]
        }
      };
    }
  })
  .build();

const donationEvent = donation.extend({ kind: z.literal('donation') });
const giftEvent = gift.extend({ kind: z.literal('gift') });

export const donationCreated = SlateTrigger.create(spec, {
  key: 'donation_created',
  name: 'New Donation'
})
  .triggerGroup(givingActivity)
  .input(donationEvent)
  .output(donation)
  .eventAttributes(['donationId', 'status'])
  .matches(payload => donationEvent.safeParse(payload).success)
  .map(async ({ input: { kind, ...output } }) => ({
    type: 'donation.created',
    id: `donation:${output.donationId}`,
    output
  }))
  .build();

export const giftResponded = SlateTrigger.create(spec, {
  key: 'gift_status_changed',
  name: 'Gift Status Changed'
})
  .triggerGroup(givingActivity)
  .input(giftEvent)
  .output(gift)
  .eventAttributes(['giftCode', 'status'])
  .matches(payload => giftEvent.safeParse(payload).success)
  .map(async ({ input: { kind, ...output } }) => ({
    type: 'gift.status_changed',
    id: `gift:${output.giftCode}:${output.status}`,
    output
  }))
  .build();
