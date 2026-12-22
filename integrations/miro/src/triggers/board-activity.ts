import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { MiroClient } from '../lib/client';
import { spec } from '../spec';

const pageSize = 50;
const lagMs = 120_000;
const id = z.string().min(1).max(256);
const stamp = z.string().refine(value => Number.isFinite(Date.parse(value)));
const outputSchema = z.object({
  boardId: id,
  teamId: id,
  name: z.string(),
  createdAt: stamp.optional(),
  modifiedAt: stamp.optional()
});
const eventSchema = z.object({
  type: z.enum(['board.created', 'board.updated']),
  id: z.string(),
  board: outputSchema
});
const stateSchema = z.object({ teamId: id, through: z.number().int().nonnegative() });
const boardSchema = z.object({
  id,
  name: z.string(),
  createdAt: stamp.optional(),
  modifiedAt: stamp.optional(),
  team: z.object({ id }).optional()
});
const pageSchema = z.object({
  data: z.array(boardSchema).max(pageSize),
  total: z.number().int().nonnegative().optional()
});
const tokenContextSchema = z.object({ team: z.object({ id }) });

const teamFor = async (auth: { teamId?: string; token: string }, client: MiroClient) =>
  auth.teamId ||
  parseWithServiceError(
    tokenContextSchema,
    await client.getCurrentUser(),
    'Miro did not identify the team for this connection.'
  ).team.id;

export const boardActivity = triggerGroup(spec, {
  key: 'board_activity',
  name: 'Board Activity',
  description: 'Watch new boards and recent board updates in the connected Miro team.',
  eventSchema
})
  .routingMatchers(async ctx => [
    { teamId: await teamFor(ctx.auth, new MiroClient(ctx.auth)) }
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const client = new MiroClient(ctx.auth);
      const teamId = await teamFor(ctx.auth, client);
      if (ctx.input.state == null) {
        return { events: [], updatedState: { teamId, through: Date.now() } };
      }
      const state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'Miro has an invalid board activity checkpoint.'
      );
      if (teamId !== state.teamId) {
        throw createApiServiceError('The Miro checkpoint belongs to a different team.');
      }
      const through = Date.now() - lagMs;
      if (through <= state.through) return { events: [] };
      const events = new Map<
        string,
        { payload: z.infer<typeof eventSchema>; idempotencyKey: string }
      >();
      for (const kind of ['created', 'updated'] as const) {
        const type = kind === 'created' ? 'board.created' : 'board.updated';
        const sort = kind === 'created' ? 'last_created' : 'last_modified';
        const page = parseWithServiceError(
          pageSchema,
          await client.getBoards({ teamId, sort, limit: pageSize }),
          'Miro returned an invalid board activity page.'
        );
        let oldest = Number.POSITIVE_INFINITY;
        for (const board of page.data) {
          if (board.team && board.team.id !== teamId) {
            throw createApiServiceError('Miro returned a board from a different team.');
          }
          const created =
            board.createdAt === undefined ? undefined : Date.parse(board.createdAt);
          const modified =
            board.modifiedAt === undefined ? undefined : Date.parse(board.modifiedAt);
          const occurred = kind === 'created' ? created : modified;
          if (occurred === undefined) continue;
          oldest = Math.min(oldest, occurred);
          if (occurred < state.through || occurred >= through) continue;
          if (kind === 'updated' && (created === undefined || occurred <= created)) continue;
          const key = `${type}:${board.id}${kind === 'updated' ? `:${board.modifiedAt}` : ''}`;
          events.set(key, {
            idempotencyKey: key,
            payload: {
              type,
              id: key,
              board: {
                boardId: board.id,
                teamId,
                name: board.name,
                createdAt: board.createdAt,
                modifiedAt: board.modifiedAt
              }
            }
          });
        }
        // Offsets on a changing sort order cannot provide a reliable continuation.
        const hasMore =
          page.total === undefined
            ? page.data.length === pageSize
            : page.total > page.data.length;
        if (hasMore && oldest >= state.through) {
          ctx.warn({
            message: 'miro_board_activity_slice_limit',
            metadata: { sort, limit: pageSize }
          });
        }
      }
      return { events: [...events.values()], updatedState: { teamId, through } };
    }
  })
  .build();

const makeTrigger = (
  key: 'board_created' | 'board_updated',
  type: 'board.created' | 'board.updated',
  name: string
) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(boardActivity)
    .input(eventSchema.extend({ type: z.literal(type) }))
    .output(outputSchema)
    .eventAttributes(['boardId', 'teamId'])
    .matches(payload => {
      const result = eventSchema.safeParse(payload);
      return result.success && result.data.type === type;
    })
    .map(async ctx => ({ type, id: ctx.input.id, output: ctx.input.board }))
    .build();

export const boardCreated = makeTrigger('board_created', 'board.created', 'Board Created');
export const boardUpdated = makeTrigger('board_updated', 'board.updated', 'Board Updated');
