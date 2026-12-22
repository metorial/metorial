import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

let seasonTypeSchema = z.enum([
  'regular',
  'postseason',
  'both',
  'allstar',
  'spring_regular',
  'spring_postseason'
]);
let selectionSchema = z.object({
  year: z.number().int().min(1869).max(9999).describe('College football season year.'),
  team: z.string().trim().min(1).max(200).describe('Team name as shown by Get Team Info.'),
  seasonType: seasonTypeSchema
    .optional()
    .describe('Season type to watch. Omit for regular and postseason games.')
});
let gameSchema = z.object({
  id: z.number().int(),
  season: z.number().int(),
  week: z.number().int(),
  seasonType: seasonTypeSchema,
  startDate: z.string().datetime({ offset: true }),
  completed: z.boolean(),
  homeId: z.number().int(),
  homeTeam: z.string(),
  homePoints: z.number().int().nullable(),
  awayId: z.number().int(),
  awayTeam: z.string(),
  awayPoints: z.number().int().nullable()
});
let completedSchema = gameSchema.extend({ completed: z.literal(true) });
let stateSchema = z.object({
  scope: z.string(),
  completedIds: z.array(z.number().int()).max(200)
});
let eventId = (id: number) => `game:${id}:completed`;

export let games = triggerGroup(spec, {
  key: 'games',
  name: 'Games',
  eventSchema: completedSchema,
  selectionSchema
})
  .polling({
    intervalSeconds: 3600,
    pollEvents: async ctx => {
      let selection = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a season year and team to watch.'
      );
      let seasonType = selection.seasonType ?? 'both';
      let scope = JSON.stringify([selection.year, selection.team, seasonType]);
      let previous =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved game checkpoint is invalid.'
            );
      let client = new Client({ token: ctx.auth.token });
      let rows = parseWithServiceError(
        z.array(gameSchema),
        await client.getGames({ ...selection, seasonType }),
        'College Football Data returned an invalid game list.'
      );
      if (rows.some(row => row.season !== selection.year)) {
        throw createApiServiceError(
          'College Football Data returned a game from another season.'
        );
      }

      let completedIds = new Set(previous?.scope === scope ? previous.completedIds : []);
      let events = [];
      for (let row of rows) {
        if (!row.completed || completedIds.has(row.id)) continue;
        completedIds.add(row.id);
        if (previous?.scope === scope) {
          events.push({
            payload: { ...row, completed: true as const },
            idempotencyKey: eventId(row.id)
          });
        }
      }
      if (completedIds.size > 200) {
        throw createApiServiceError(
          'Too many completed games were returned for this team and season.'
        );
      }
      return { events, updatedState: { scope, completedIds: [...completedIds] } };
    }
  })
  .routingMatchers(async () => [{ dataset: 'college_football_games' }])
  .build();

export let gameCompleted = SlateTrigger.create(spec, {
  key: 'game_completed',
  name: 'Game Completed',
  description:
    'Triggers when a game for the selected team and season is first reported complete.'
})
  .triggerGroup(games)
  .input(completedSchema)
  .output(completedSchema.omit({ id: true }).extend({ gameId: z.number().int() }))
  .eventAttributes(['gameId', 'season', 'homeId', 'awayId'])
  .matches(payload => completedSchema.safeParse(payload).success)
  .map(async ctx => {
    let { id, ...game } = ctx.input;
    return { type: 'game.completed', id: eventId(id), output: { gameId: id, ...game } };
  })
  .build();
