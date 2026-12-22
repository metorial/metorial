import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const selectionSchema = z.object({
  sportKey: z
    .string()
    .regex(/^[a-z0-9_]{1,120}$/)
    .describe('Sport key from List Sports for a league with Scores & Results coverage.')
});
const instant = z.iso.datetime({ offset: true });
const scoreSchema = z.object({ name: z.string(), score: z.string() });
const rowSchema = z.object({
  id: z.string().min(1),
  sport_key: selectionSchema.shape.sportKey,
  sport_title: z.string(),
  commence_time: instant,
  completed: z.boolean(),
  home_team: z.string().nullable(),
  away_team: z.string().nullable(),
  scores: z.array(scoreSchema).nullable(),
  last_update: instant.nullable()
});
const outputSchema = selectionSchema.extend({
  eventId: rowSchema.shape.id,
  sportTitle: rowSchema.shape.sport_title,
  commenceTime: instant,
  completed: z.literal(true),
  homeTeam: rowSchema.shape.home_team,
  awayTeam: rowSchema.shape.away_team,
  scores: rowSchema.shape.scores,
  scoreUpdatedAt: rowSchema.shape.last_update
});
const maxEntries = 2048;
const retention = 4 * 86_400_000;
const stateSchema = z.object({
  version: z.literal(1),
  sportKey: selectionSchema.shape.sportKey,
  seen: z.array(seenEntrySchema).max(maxEntries)
});
const eventId = (row: z.infer<typeof outputSchema>) => `${row.sportKey}:${row.eventId}`;

export const gameResults = triggerGroup(spec, {
  key: 'game_results',
  name: 'Game Results',
  eventSchema: outputSchema,
  selectionSchema
})
  .routingMatchers(async ({ auth }) => [
    { credentialId: createHash('sha256').update(auth.token).digest('hex') }
  ])
  .polling({
    intervalSeconds: 14_400,
    pollEvents: async ctx => {
      const { sportKey } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Choose a sport key with Scores & Results coverage.'
      );
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid The Odds API game results checkpoint.'
            );
      if (saved && saved.sportKey !== sportKey) {
        throw createApiServiceError('The game results checkpoint is for a different sport.');
      }
      const now = Date.now();
      const rows = parseWithServiceError(
        z.array(rowSchema),
        await new Client(ctx.auth).getScores({
          sport: sportKey,
          daysFrom: 3,
          dateFormat: 'iso'
        }),
        'The Odds API returned an invalid scores response.'
      );
      const seen = new Map((saved?.seen ?? []).map(row => [row.key, row]));
      const events: { payload: z.infer<typeof outputSchema>; idempotencyKey: string }[] = [];
      for (const row of rows) {
        if (row.sport_key !== sportKey) {
          throw createApiServiceError('The Odds API returned scores for a different sport.');
        }
        if (!row.completed) continue;
        const payload = {
          eventId: row.id,
          sportKey,
          sportTitle: row.sport_title,
          commenceTime: row.commence_time,
          completed: true as const,
          homeTeam: row.home_team,
          awayTeam: row.away_team,
          scores: row.scores,
          scoreUpdatedAt: row.last_update
        };
        const idempotencyKey = eventId(payload);
        const key = seenEntryKey(idempotencyKey);
        if (saved && !seen.has(key)) events.push({ payload, idempotencyKey });
        // Refresh while the game is visible so a long-running fixture or score correction cannot re-emit.
        seen.set(key, { key, at: now });
      }
      const retained = pruneSeenEntries(seen.values(), {
        cutoff: now - retention,
        maxEntries,
        onOverflow: () => {
          throw createApiServiceError(
            'The sport exceeded the game results checkpoint capacity.'
          );
        }
      });
      return { events, updatedState: { version: 1, sportKey, seen: retained } };
    }
  })
  .build();

export const gameCompleted = SlateTrigger.create(spec, {
  key: 'game_completed',
  name: 'Game Completed',
  description:
    'Occurs when The Odds API first reports a game as completed for the selected sport.'
})
  .triggerGroup(gameResults)
  .input(outputSchema)
  .output(outputSchema)
  .eventAttributes(['eventId', 'sportKey'])
  .matches(payload => outputSchema.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'game.completed', id: eventId(input), output: input }))
  .build();
