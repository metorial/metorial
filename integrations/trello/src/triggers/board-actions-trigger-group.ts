import { createApiServiceError, parseWithServiceError, triggerGroup } from 'slates';
import { z } from 'zod';
import { TrelloClient } from '../lib/client';
import { spec } from '../spec';

const objectId = z.string().regex(/^[a-f0-9]{24}$/);
const limit = 1000;
const minute = 60_000;
const day = 24 * 60 * minute;
const selectionSchema = z.object({
  boardId: objectId.describe('Full board ID. Use Get Boards to find an accessible board.')
});
const identity = z.object({ id: objectId });
const getMemberId = async (client: TrelloClient) =>
  parseWithServiceError(
    identity,
    await client.getMember('me', 'id'),
    'Trello returned an invalid member.'
  ).id;
const instant = z.number().int().min(1).max(8_640_000_000_000_000);
const stateSchema = z
  .object({
    boardId: objectId,
    memberId: objectId,
    from: instant,
    pendingTo: instant.optional()
  })
  .refine(
    ({ from, pendingTo }) =>
      pendingTo === undefined || (pendingTo > from && pendingTo - from <= day)
  );
const eventName = z.enum(['createCard', 'copyCard', 'updateCard', 'commentCard']);
const actionSchema = z.object({
  id: objectId,
  type: z.string(),
  date: z.string().datetime({ offset: true }),
  idMemberCreator: objectId.nullable().optional(),
  data: z
    .object({
      board: identity.passthrough().optional(),
      card: identity.extend({ name: z.string().optional() }).passthrough().optional()
    })
    .passthrough()
});
export const boardActionSchema = z.object({
  actionId: objectId,
  event: eventName,
  boardId: objectId,
  cardId: objectId,
  cardName: z.string().optional(),
  actorId: objectId.nullable().optional(),
  occurredAt: z.string(),
  data: z.record(z.string(), z.unknown())
});
export const boardActionKey = ({ boardId, actionId }: z.infer<typeof boardActionSchema>) =>
  `${boardId}:${actionId}`;

// https://developer.atlassian.com/cloud/trello/guides/rest-api/action-types/
// https://developer.atlassian.com/cloud/trello/guides/rest-api/api-introduction/#paging
export const boardActions = triggerGroup(spec, {
  key: 'board_actions',
  name: 'Board Card Actions',
  description: 'Watch recorded card creation, changes, and new comments on a selected board.',
  selectionSchema,
  eventSchema: boardActionSchema
})
  .routingMatchers(async ctx => [{ memberId: await getMemberId(new TrelloClient(ctx.auth)) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let { boardId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a Trello board.'
      );
      let client = new TrelloClient(ctx.auth);
      let [memberId, rawBoard] = await Promise.all([
        getMemberId(client),
        client.getBoard(boardId, 'id')
      ]);
      let board = parseWithServiceError(
        identity,
        rawBoard,
        'Trello returned an invalid board.'
      );
      if (board.id !== boardId)
        throw createApiServiceError('The selected Trello board did not match.');
      let state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid saved Trello board checkpoint.'
            );
      if (!state || state.memberId !== memberId || state.boardId !== boardId) {
        return { events: [], updatedState: { memberId, boardId, from: Date.now() } };
      }

      // Use date windows that fit a single page so an action's ID-derived cursor
      // cannot skip another action with the same timestamp.
      let to = Math.min(Date.now() - 2 * minute, state.pendingTo ?? state.from + day);
      if (to <= state.from) return { events: [] };
      for (let attempt = 0; attempt < 8; attempt++) {
        let rows = parseWithServiceError(
          z.array(actionSchema).max(limit),
          await client.getBoardActions(boardId, {
            filter: eventName.options.join(','),
            limit,
            memberCreator: false,
            since: new Date(state.from - 1).toISOString(),
            before: new Date(to).toISOString()
          }),
          'Trello returned invalid board actions.'
        );
        if (rows.length === limit) {
          if (to <= state.from + 1) {
            throw createApiServiceError(
              'The Trello board action window is too dense to read safely at millisecond resolution.'
            );
          }
          to = state.from + Math.floor((to - state.from) / 2);
          continue;
        }
        let events = new Map<string, z.infer<typeof boardActionSchema>>();
        for (let row of rows) {
          let timestamp = Date.parse(row.date);
          if (timestamp < state.from || timestamp >= to) continue;
          let event = eventName.safeParse(row.type);
          if (!event.success) continue;
          if ((row.data.board && row.data.board.id !== boardId) || !row.data.card) {
            throw createApiServiceError(
              'Trello returned a card action without matching board or card identity.'
            );
          }
          let payload = {
            actionId: row.id,
            event: event.data,
            boardId,
            cardId: row.data.card.id,
            cardName: row.data.card.name,
            actorId: row.idMemberCreator,
            occurredAt: row.date,
            data: row.data
          };
          events.set(boardActionKey(payload), payload);
        }
        return {
          events: [...events]
            .reverse()
            .map(([idempotencyKey, payload]) => ({ idempotencyKey, payload })),
          updatedState: { memberId, boardId, from: to }
        };
      }
      // The next poll starts with the smaller candidate, but has not consumed any of it.
      return { events: [], updatedState: { ...state, pendingTo: to } };
    }
  })
  .build();
