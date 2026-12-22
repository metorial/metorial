import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { transactionSchema } from '../lib/models';
import { knowledge } from '../lib/validation';
import { spec } from '../spec';

const selectionSchema = z.object({
  budgetId: z.uuid().describe('A budget returned by List Budgets.')
});
const stateSchema = selectionSchema.extend({ serverKnowledge: knowledge });
const eventSchema = stateSchema.extend({ transaction: transactionSchema });
const outputSchema = z.object({
  budgetId: z.uuid(),
  transactionId: z.string(),
  accountId: z.string(),
  date: z.string(),
  amountMilliunits: z.number(),
  payeeId: z.string().nullable().optional(),
  categoryId: z.string().nullable().optional(),
  deleted: z.boolean()
});
const invalidSync = () =>
  createApiServiceError('YNAB returned an inconsistent transaction delta.', {
    reason: 'ynab_transaction_delta_invalid'
  });
const readSelection = (input: unknown) =>
  parseWithServiceError(selectionSchema, input, 'Select an authorized YNAB budget.');
const eventId = (event: z.infer<typeof eventSchema>) =>
  `${event.budgetId}:${event.transaction.id}:${event.serverKnowledge}`;

export const transactionChanges = triggerGroup(spec, {
  key: 'transaction_changes',
  name: 'Transaction Changes',
  description: 'Watch transactions in a selected YNAB budget.',
  eventSchema,
  selectionSchema
})
  .selectionOptions({
    budgetId: {
      list: async ctx => {
        if (ctx.input.pageToken !== null)
          throw createApiServiceError('Budget discovery does not use a page token.');
        const plans = await new Client(ctx.auth).getBudgets();
        const query = ctx.input.query?.toLowerCase();
        return {
          options: plans
            .filter(
              plan => !query || plan.name.toLowerCase().includes(query) || plan.id === query
            )
            .map(plan => ({ value: plan.id, label: plan.name })),
          nextPageToken: null
        };
      }
    }
  })
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { budgetId } = readSelection(ctx.input.selection);
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(stateSchema, ctx.input.state, 'Invalid YNAB sync state.');
      if (state && state.budgetId !== budgetId)
        throw createApiServiceError('The YNAB sync state belongs to a different budget.');

      const { transactions, serverKnowledge } = await new Client(ctx.auth).getTransactions(
        budgetId,
        { sinceDate: '1900-01-01', lastKnowledge: state?.serverKnowledge }
      );
      if (
        serverKnowledge === undefined ||
        (state &&
          (serverKnowledge < state.serverKnowledge ||
            (serverKnowledge === state.serverKnowledge && transactions.length > 0))) ||
        new Set(transactions.map(transaction => transaction.id)).size !== transactions.length
      )
        throw invalidSync();

      return {
        updatedState: { budgetId, serverKnowledge },
        events: state
          ? transactions.map(transaction => {
              const payload = { budgetId, serverKnowledge, transaction };
              return { payload, idempotencyKey: eventId(payload) };
            })
          : []
      };
    }
  })
  .routingMatchers(async ctx => [{ userId: (await new Client(ctx.auth).getUser()).id }])
  .build();

export const transactionChanged = SlateTrigger.create(spec, {
  key: 'transaction_changed',
  name: 'Transaction Changed',
  description: 'A transaction was added, changed, or deleted in the selected budget.'
})
  .triggerGroup(transactionChanges)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['budgetId', 'transactionId', 'accountId', 'deleted'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: input.transaction.deleted ? 'transaction.deleted' : 'transaction.changed',
    id: eventId(input),
    output: {
      budgetId: input.budgetId,
      transactionId: input.transaction.id,
      accountId: input.transaction.account_id,
      date: input.transaction.date,
      amountMilliunits: input.transaction.amount,
      payeeId: input.transaction.payee_id,
      categoryId: input.transaction.category_id,
      deleted: input.transaction.deleted
    }
  }))
  .build();
