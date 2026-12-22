import {
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { type Client, clientFor } from '../lib/client';
import { environment, environments, invalid } from '../lib/validation';
import { spec } from '../spec';

// Transactions are filtered by swipe time and can be listed late, so re-read recent hours.
const overlap = 6 * 3_600_000;
const maxSeen = 10_000;
const id = z.string().min(1);
const stamp = z.number().int().nonnegative().max(8_640_000_000_000_000);
const mode = z.enum(environments);
const output = z.object({
  transactionId: id,
  businessId: id,
  environment: mode,
  occurredAt: z.iso.datetime({ offset: true }),
  status: id,
  cardId: id.nullish(),
  entityAmount: z.object({ value: z.number().int(), currency: id }).nullish()
});
const checkpoint = z.object({
  businessId: id,
  environment: mode,
  start: stamp,
  activatedAt: stamp,
  seen: z.array(seenEntrySchema).max(maxSeen),
  pending: z.object({ end: stamp, cursor: z.string().min(1).max(8192) }).optional()
});
const identity = async (client: Client) =>
  parseWithServiceError(
    id,
    (await client.getBusiness()).id,
    'Ramp did not return a business ID.'
  );
const eventKey = (event: z.infer<typeof output>) =>
  `${event.environment}:${event.businessId}:${event.transactionId}`;

export const cardTransactions = triggerGroup(spec, {
  key: 'card_transactions',
  name: 'Card Transactions',
  eventSchema: output
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const currentMode = environment(ctx.auth.environment ?? ctx.config.environment);
      const client = clientFor(ctx);
      const businessId = await identity(client);
      if (ctx.input.state === null) {
        const now = Date.now();
        return {
          events: [],
          updatedState: {
            businessId,
            environment: currentMode,
            start: now,
            activatedAt: now,
            seen: []
          }
        };
      }
      const saved = parseWithServiceError(
        checkpoint,
        ctx.input.state,
        'Invalid Ramp transaction checkpoint.'
      );
      if (saved.businessId !== businessId || saved.environment !== currentMode)
        throw invalid(
          'The transaction checkpoint belongs to a different Ramp business or environment.'
        );

      const end =
        saved.pending?.end ?? Math.min(Date.now() - 300_000, saved.start + 3_600_000);
      if (end <= saved.start) {
        if (saved.pending) throw invalid('Invalid pending Ramp transaction window.');
        return { events: [] };
      }
      const from = Math.max(saved.activatedAt, saved.start - overlap);
      const seen = new Map(saved.seen.map(entry => [entry.key, entry]));
      const filters = {
        fromDate: new Date(Math.max(0, from - 1)).toISOString(),
        toDate: new Date(end).toISOString(),
        state: 'ALL',
        pageSize: 100
      };
      let start = saved.pending?.cursor;
      const cursors = new Set([start]);
      const events = new Map<
        string,
        { payload: z.infer<typeof output>; idempotencyKey: string }
      >();
      for (let index = 0; index < 5; index++) {
        const page = await client.listTransactions({ ...filters, start });
        if (page.data.length > filters.pageSize)
          throw invalid('Ramp exceeded the transaction page size.');
        for (const raw of page.data) {
          const payload = parseWithServiceError(
            output,
            {
              transactionId: raw.id,
              businessId,
              environment: currentMode,
              occurredAt: raw.user_transaction_time,
              status: raw.state,
              cardId: raw.card_id,
              entityAmount: raw.entity_amount
            },
            'Ramp returned an invalid card transaction.'
          );
          const time = Date.parse(payload.occurredAt);
          if (time < from || time >= end) continue;
          const idempotencyKey = eventKey(payload);
          const key = seenEntryKey(idempotencyKey);
          if (seen.has(key)) continue;
          seen.set(key, { key, at: time });
          events.set(idempotencyKey, { payload, idempotencyKey });
        }
        const next = page.page.next;

        if (!next)
          return {
            events: [...events.values()],
            updatedState: {
              businessId,
              environment: currentMode,
              start: end,
              activatedAt: saved.activatedAt,
              seen: pruneSeenEntries(seen.values(), {
                cutoff: end - overlap,
                maxEntries: maxSeen,
                onOverflow: () => ctx.warn('ramp_card_transaction_dedup_limit')
              })
            }
          };
        if (cursors.has(next) || next.length > 8192)
          throw invalid('Ramp returned an invalid transaction cursor.');
        cursors.add(next);
        start = next;
      }
      return {
        events: [...events.values()],
        updatedState: {
          ...saved,
          seen: pruneSeenEntries(seen.values(), {
            cutoff: from,
            maxEntries: maxSeen,
            onOverflow: () => ctx.warn('ramp_card_transaction_dedup_limit')
          }),
          pending: { end, cursor: start }
        }
      };
    }
  })
  .routingMatchers(async ctx => [
    {
      businessId: await identity(clientFor(ctx)),
      environment: environment(ctx.auth.environment ?? ctx.config.environment)
    }
  ])
  .build();

export const cardTransactionRecorded = SlateTrigger.create(spec, {
  key: 'card_transaction_recorded',
  name: 'Card Transaction Recorded',
  description: 'A new Ramp card transaction was recorded, including declined transactions.'
})
  .triggerGroup(cardTransactions)
  .input(output)
  .output(output)
  .eventAttributes(['transactionId', 'businessId', 'status', 'cardId'])
  .matches(payload => output.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'card_transaction.recorded',
    id: eventKey(input),
    output: input
  }))
  .build();
