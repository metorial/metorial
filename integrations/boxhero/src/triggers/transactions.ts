import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { mapTransaction, transactionSchema } from '../lib/schemas';
import { spec } from '../spec';

const overlap = 5 * 60_000;
const lookback = 3 * 24 * 60 * 60_000;
const maxPages = 50;
const eventSchema = z.object({
  id: z.number().int(),
  type: z.string(),
  createdAt: z.string()
});
const stateSchema = z.object({
  through: z.number(),
  seen: z.array(z.tuple([z.number(), z.number()]))
});

export const transactionEvents = triggerGroup(spec, {
  key: 'transaction_events',
  name: 'Inventory Transaction Events',
  eventSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved BoxHero transaction checkpoint is invalid.'
            );
      const now = Date.now();
      const since = state?.through ?? now;
      const client = new Client(ctx.auth);
      const seen = new Map(state?.seen);
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let cursor: string | undefined;
      let complete = false;

      for (let page = 0; page < maxPages && !complete; page++) {
        const result = await client.listTransactionSummaries(cursor);
        for (const row of result.items) {
          const createdAt = Date.parse(row.created_at);
          if (createdAt < since - overlap || seen.has(row.id)) continue;
          seen.set(row.id, createdAt);
          if (state)
            events.push({
              idempotencyKey: `boxhero:transaction:${row.id}`,
              payload: { id: row.id, type: row.type, createdAt: row.created_at }
            });
        }
        // Newest transaction time first, so older pages only hold older movements.
        const last = result.items.at(-1);
        complete =
          !result.has_more || !last || Date.parse(last.transaction_time) < since - lookback;
        cursor = String(result.cursor);
      }
      // Failing here would widen the window on every retry and never recover.
      if (!complete) ctx.warn('boxhero_transaction_poll_page_limit');
      return {
        events: events.reverse(),
        updatedState: {
          through: now,
          seen: [...seen].filter(([, at]) => at >= now - overlap)
        }
      };
    }
  })
  .build();

export const transactionCreated = SlateTrigger.create(spec, {
  key: 'transaction_created',
  name: 'Inventory Transaction Created',
  description: 'Runs when a stock in, stock out, adjustment, or move transaction is recorded.'
})
  .triggerGroup(transactionEvents)
  .input(eventSchema)
  .output(transactionSchema.omit({ raw: true }))
  .eventAttributes(['transactionId', 'type'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ctx => {
    const { raw, ...output } = mapTransaction(
      await new Client(ctx.auth).getTransaction(ctx.input.id)
    );
    return {
      type: 'transaction.created',
      id: String(ctx.input.id),
      output
    };
  })
  .build();
