import { createApiServiceError, parseWithServiceError, triggerGroup } from 'slates';
import { z } from 'zod';
import { MondayClient } from '../lib/client';
import { spec } from '../spec';

const id = z.string().regex(/^[1-9]\d{0,29}$/);
const limit = 1_000;
const minute = 60_000;
const day = 24 * 60 * minute;
const selectionSchema = z.object({
  boardId: id.describe('Board ID. Use List Boards to find an accessible board.')
});
const sourceSchema = z.object({
  account: z.object({ id }),
  boards: z.array(z.object({ id }))
});
const instant = z.number().int().min(1).max(8_640_000_000_000_000);
const stateSchema = z
  .object({ accountId: id, boardId: id, from: instant, pendingTo: instant.optional() })
  .refine(
    ({ from, pendingTo }) =>
      pendingTo === undefined || (pendingTo > from && pendingTo - from <= day)
  );
const eventName = z.enum(['create_pulse', 'update_column_value']);
const log = z.object({
  id: z.string().min(1),
  event: z.string(),
  data: z.string(),
  entity: z.string(),
  account_id: z.string(),
  created_at: z.string().regex(/^\d{17}$/),
  user_id: z.string()
});
export const activitySchema = z.object({
  activityId: z.string(),
  event: eventName,
  entity: z.string(),
  boardId: id,
  accountId: id,
  actorAccountId: z.string(),
  userId: z.string(),
  occurredAt: z.string(),
  data: z.string().describe('Event-specific data as JSON text.')
});
export const activityKey = ({
  accountId,
  boardId,
  activityId
}: z.infer<typeof activitySchema>) => `${accountId}:${boardId}:${activityId}`;

const getAccount = async (client: MondayClient) =>
  parseWithServiceError(
    sourceSchema.pick({ account: true }),
    await client.query('{ account { id } }', undefined, 'identify account'),
    'monday.com did not return an account ID.'
  ).account.id;

// https://developer.monday.com/api-reference/reference/activity-logs
export const boardActivity = triggerGroup(spec, {
  key: 'board_activity',
  name: 'Board Activity',
  description: 'Watch item creation and column changes recorded on a selected board.',
  selectionSchema,
  eventSchema: activitySchema
})
  .routingMatchers(async ctx => [
    { accountId: await getAccount(new MondayClient({ token: ctx.auth.token })) }
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let { boardId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a monday.com board.'
      );
      let client = new MondayClient({ token: ctx.auth.token });
      let source = parseWithServiceError(
        sourceSchema,
        await client.query(
          'query ($ids: [ID!]) { account { id } boards(ids: $ids) { id } }',
          { ids: [boardId] },
          'verify board'
        ),
        'monday.com returned an invalid board identity.'
      );
      if (source.boards.length !== 1 || source.boards[0]?.id !== boardId) {
        throw createApiServiceError('The selected monday.com board is not accessible.');
      }
      let accountId = source.account.id;
      let state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid saved monday.com activity checkpoint.'
            );
      if (!state || state.accountId !== accountId || state.boardId !== boardId) {
        return { events: [], updatedState: { accountId, boardId, from: Date.now() } };
      }
      if (state.from < Date.now() - 90 * day + minute) {
        throw createApiServiceError(
          'The monday.com activity checkpoint exceeds the 90-day history window. Re-enable the trigger to start from now.'
        );
      }
      // Page offsets cannot safely disambiguate tied timestamps. Split saturated ranges
      // until the complete half-open window fits a single result, then commit only that range.
      let to = Math.min(Date.now() - 2 * minute, state.pendingTo ?? state.from + day);
      if (to <= state.from) return { events: [] };
      for (let attempt = 0; attempt < 8; attempt++) {
        let response = parseWithServiceError(
          z.object({
            boards: z.array(z.object({ id, activity_logs: z.array(log).max(limit) }))
          }),
          await client.query(
            `query ($ids: [ID!], $from: ISO8601DateTime!, $to: ISO8601DateTime!, $limit: Int!) {
              boards(ids: $ids) { id activity_logs(from: $from, to: $to, limit: $limit, page: 1) {
                id event data entity account_id created_at user_id
              } }
            }`,
            {
              ids: [boardId],
              from: new Date(state.from - 1).toISOString(),
              to: new Date(to).toISOString(),
              limit
            },
            'read board activity'
          ),
          'monday.com returned invalid board activity.'
        );
        let board = response.boards[0];
        if (response.boards.length !== 1 || board?.id !== boardId) {
          throw createApiServiceError('monday.com returned activity for a different board.');
        }
        if (board.activity_logs.length === limit) {
          if (to <= state.from + 1) {
            throw createApiServiceError(
              'The monday.com activity window is too dense to read safely at millisecond resolution.'
            );
          }
          to = state.from + Math.floor((to - state.from) / 2);
          continue;
        }
        let events = new Map<string, z.infer<typeof activitySchema>>();
        for (let row of board.activity_logs) {
          let timestamp = BigInt(row.created_at);
          if (timestamp < BigInt(state.from) * 10_000n || timestamp >= BigInt(to) * 10_000n)
            continue;
          let event = eventName.safeParse(row.event);
          if (!event.success) continue;
          let payload = {
            activityId: row.id,
            event: event.data,
            entity: row.entity,
            boardId,
            accountId,
            actorAccountId: row.account_id,
            userId: row.user_id,
            occurredAt: new Date(Number((timestamp + 5_000n) / 10_000n)).toISOString(),
            data: row.data
          };
          events.set(activityKey(payload), payload);
        }
        return {
          events: [...events]
            .reverse()
            .map(([idempotencyKey, payload]) => ({ idempotencyKey, payload })),
          updatedState: { accountId, boardId, from: to }
        };
      }
      // The next poll starts with the smaller candidate, but has not consumed any of it.
      return { events: [], updatedState: { ...state, pendingTo: to } };
    }
  })
  .build();
