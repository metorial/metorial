import { parseWithServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const overlap = 10 * 60_000;
const rowSchema = z.object({
  id: z.number().int(),
  group_id: z.number().nullish(),
  description: z.string().nullish(),
  cost: z.string().nullish(),
  currency_code: z.string().nullish(),
  date: z.string().nullish(),
  payment: z.boolean().nullish(),
  created_at: z.string(),
  updated_at: z.string(),
  deleted_at: z.string().nullish()
});
const outputSchema = z.object({
  expenseId: z.number(),
  groupId: z.number().nullable(),
  description: z.string().nullable(),
  cost: z.string().nullable(),
  currencyCode: z.string().nullable(),
  date: z.string().nullable(),
  payment: z.boolean().describe('Whether this is a settle-up payment'),
  createdAt: z.string(),
  updatedAt: z.string(),
  deletedAt: z.string().nullable()
});
const eventSchema = z.object({
  action: z.enum(['created', 'updated']),
  expense: outputSchema
});
const stateSchema = z.object({
  through: z.number(),
  seen: z.array(z.tuple([z.number(), z.number()]))
});

export const expenseEvents = triggerGroup(spec, {
  key: 'expense_events',
  name: 'Expense Events',
  eventSchema
})
  .routingMatchers(async ctx => {
    const user = await new Client(ctx.auth).getCurrentUser();
    return [{ userId: String(user.id) }];
  })
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const now = Date.now();
      if (ctx.input.state == null)
        return { events: [], updatedState: { through: now, seen: [] } };
      const state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'The saved Splitwise expense checkpoint is invalid.'
      );
      const from = state.through - overlap;
      const client = new Client(ctx.auth);
      const previous = new Map(state.seen);
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      const done = () => ({
        events,
        updatedState: {
          through: now,
          seen: [...previous].filter(([, at]) => at >= now - overlap)
        }
      });
      for (let page = 0; page < 50; page++) {
        const rows = parseWithServiceError(
          z.array(z.unknown()),
          await client.getExpenses({
            updated_after: new Date(from).toISOString(),
            updated_before: new Date(now).toISOString(),
            limit: 100,
            offset: page * 100
          }),
          'Splitwise returned an invalid expense list.'
        );
        for (const value of rows) {
          const parsed = rowSchema.safeParse(value);
          if (!parsed.success || Number.isNaN(Date.parse(parsed.data.updated_at))) {
            ctx.warn('splitwise_expense_skipped');
            continue;
          }
          const row = parsed.data;
          const updated = Date.parse(row.updated_at);
          const known = previous.get(row.id);
          if (known !== undefined && updated <= known) continue;
          previous.set(row.id, updated);
          const created =
            known === undefined && !row.deleted_at && Date.parse(row.created_at) >= from;
          events.push({
            idempotencyKey: `${row.id}:${row.updated_at}`,
            payload: {
              action: created ? 'created' : 'updated',
              expense: {
                expenseId: row.id,
                groupId: row.group_id ?? null,
                description: row.description ?? null,
                cost: row.cost ?? null,
                currencyCode: row.currency_code ?? null,
                date: row.date ?? null,
                payment: row.payment ?? false,
                createdAt: row.created_at,
                updatedAt: row.updated_at,
                deletedAt: row.deleted_at ?? null
              }
            }
          });
        }
        if (rows.length < 100) return done();
      }
      ctx.warn('splitwise_expense_window_truncated');
      return done();
    }
  })
  .build();

export const [expenseCreated, expenseUpdated] = (
  [
    { action: 'created', key: 'expense_created', name: 'Expense Created' },
    { action: 'updated', key: 'expense_updated', name: 'Expense Updated or Deleted' }
  ] as const
).map(({ action, key, name }) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(expenseEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['groupId', 'currencyCode', 'payment'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.action === action;
    })
    .map(async ({ input }) => ({
      type: `expense.${input.expense.deletedAt ? 'deleted' : input.action}`,
      id: `${input.expense.expenseId}:${input.expense.updatedAt}`,
      output: input.expense
    }))
    .build()
);
