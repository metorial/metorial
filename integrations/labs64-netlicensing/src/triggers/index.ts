import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const PAGE_SIZE = 100;
const MIN_PAGES = 2;
const PAGE_BUDGET = 10;
const SEEN_LIMIT = 2000;

const stateSchema = z.object({
  identity: z.string(),
  seen: z.array(z.tuple([z.string(), z.string()]))
});
const eventSchema = z.object({
  eventId: z.string(),
  transactionNumber: z.string(),
  status: z.string().nullable(),
  source: z.string().nullable(),
  paymentMethod: z.string().nullable(),
  dateCreated: z.string().nullable(),
  dateClosed: z.string().nullable()
});

const text = (value: unknown) => (typeof value === 'string' && value ? value : null);

export const transactionEvents = triggerGroup(spec, {
  key: 'transaction_events',
  name: 'Transaction Events',
  eventSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const identity = seenEntryKey(ctx.auth.token);
      let state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved NetLicensing transaction checkpoint is invalid.'
            );
      // The API key changed, so start over from the current transactions.
      if (state && state.identity !== identity) state = null;

      const client = new Client(ctx.auth.token);
      const previous = new Map(state?.seen);
      const current = new Map<string, string>();
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let complete = false;
      // Transactions are always listed newest first.
      for (let page = 0; page < PAGE_BUDGET && !complete; page++) {
        const rows = await client.listShopTransactions(page, PAGE_SIZE);
        let unknown = false;
        for (const row of rows) {
          const number = text(row.number);
          if (!number || current.has(number)) continue;
          const status = text(row.status) ?? '';
          current.set(number, status);
          if (!previous.has(number)) unknown = true;
          if (!state || previous.get(number) === status) continue;
          const eventId = `${identity}:${number}:${status}`;
          events.push({
            idempotencyKey: eventId,
            payload: {
              eventId,
              transactionNumber: number,
              status: text(row.status),
              source: text(row.source),
              paymentMethod: text(row.paymentMethod),
              // The API names these properties in lowercase.
              dateCreated: text(row.datecreated) ?? text(row.dateCreated),
              dateClosed: text(row.dateclosed) ?? text(row.dateClosed)
            }
          });
        }
        complete = rows.length < PAGE_SIZE || (page + 1 >= MIN_PAGES && (!state || !unknown));
      }
      if (!complete)
        ctx.warn({
          message:
            'More new NetLicensing transactions arrived than one check can read; some were skipped.',
          reason: 'netlicensing_transaction_page_budget'
        });
      for (const [number, status] of previous)
        if (!current.has(number)) current.set(number, status);
      return {
        events: events.reverse(),
        updatedState: { identity, seen: [...current].slice(0, SEEN_LIMIT) }
      };
    }
  })
  .build();

export const shopTransactionChanged = SlateTrigger.create(spec, {
  key: 'shop_transaction_changed',
  name: 'Shop Transaction Changed',
  description: 'A NetLicensing Shop transaction is created or changes status.'
})
  .triggerGroup(transactionEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['transactionNumber', 'status'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'shop_transaction.changed',
    id: input.eventId,
    output: input
  }))
  .build();
