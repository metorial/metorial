import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { money } from '../lib/schemas';
import { spec } from '../spec';

const day = 86_400_000;
const pageSize = 100;
const pageLimit = 30;
const seenLimit = 3000;
const output = z.object({
  transactionId: z.string().min(1),
  postedDate: z.iso.date(),
  transactionType: z.string().min(1).nullish(),
  cardId: z.string().nullish(),
  amount: money.nullish()
});
const checkpoint = z.object({
  userId: z.string().min(1),
  activeDate: z.iso.date(),
  lastScanDate: z.iso.date(),
  seen: z.array(seenEntrySchema).max(seenLimit)
});
const date = (time: number) => new Date(time).toISOString().slice(0, 10);
const failure = (message: string) =>
  createApiServiceError(message, { reason: 'brex_card_poll' });

export const cardTransactions = triggerGroup(spec, {
  key: 'card_transactions',
  name: 'Settled Card Transactions',
  eventSchema: output
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const client = new Client(ctx.auth);
      const { id: userId } = await client.getUserMe();
      const today = date(Date.now());
      const saved =
        ctx.input.state === null
          ? { userId, activeDate: today, lastScanDate: today, seen: [] }
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'Invalid Brex card checkpoint.'
            );
      if (
        saved.userId !== userId ||
        saved.activeDate > saved.lastScanDate ||
        saved.lastScanDate > today
      )
        throw failure('The card checkpoint does not match the current Brex user or date.');
      const cutoff = Math.max(
        Date.parse(saved.activeDate),
        Date.parse(saved.lastScanDate) - 2 * day
      );
      const seen = new Map(
        saved.seen.filter(entry => entry.at >= cutoff).map(entry => [entry.key, entry.at])
      );
      const events: { payload: z.infer<typeof output>; idempotencyKey: string }[] = [];
      const cursors = new Set<string>();
      let cursor: string | undefined;
      for (let index = 0; index < pageLimit; index++) {
        const page = await client.listCardTransactions({
          cursor,
          limit: pageSize,
          posted_at_start: new Date(cutoff).toISOString()
        });
        if (page.items.length > pageSize) throw failure('Brex exceeded the card page size.');
        for (const row of page.items) {
          const payload = parseWithServiceError(
            output,
            {
              transactionId: row.id,
              postedDate: row.posted_at_date,
              transactionType: row.type,
              cardId: row.card_id,
              amount: row.amount
            },
            'Brex returned an invalid card transaction.'
          );
          // One row outside the requested dates must not stall the checkpoint.
          if (payload.postedDate < date(cutoff) || payload.postedDate > today) continue;
          if (seen.has(row.id)) continue;
          seen.set(row.id, Date.parse(payload.postedDate));
          // The first poll records what already exists without delivering it.
          if (ctx.input.state !== null) events.push({ payload, idempotencyKey: row.id });
        }
        if (page.next_cursor === null) {
          const pruneBefore = Math.max(
            Date.parse(saved.activeDate),
            Date.parse(today) - 2 * day
          );
          const entries = [...seen].filter(([, at]) => at >= pruneBefore);
          if (entries.length > seenLimit)
            throw failure(
              'Brex card polling exceeded the checkpoint capacity; no progress was saved.'
            );
          return {
            events,
            updatedState: {
              userId,
              activeDate: saved.activeDate,
              lastScanDate: today,
              seen: entries.map(([key, at]) => ({ key, at }))
            }
          };
        }
        if (cursors.has(page.next_cursor))
          throw failure('Brex repeated the card page cursor.');
        cursors.add(page.next_cursor);
        cursor = page.next_cursor;
      }
      throw failure('Brex card polling exceeded the page limit; no progress was saved.');
    }
  })
  .routingMatchers(async ctx => [{ userId: (await new Client(ctx.auth).getUserMe()).id }])
  .build();

export const cardTransactionSettled = SlateTrigger.create(spec, {
  key: 'card_transaction_settled',
  name: 'Card Transaction Settled',
  description: 'A new settled transaction is visible on a Brex card account.'
})
  .triggerGroup(cardTransactions)
  .input(output)
  .output(output)
  .eventAttributes(['transactionId', 'cardId', 'transactionType'])
  .matches(payload => output.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'card_transaction.settled',
    id: input.transactionId,
    output: input
  }))
  .build();
