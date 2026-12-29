import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const day = 86_400_000;
const lookback = 7 * day;
const number = z.number().nullish();
const activity = z.looseObject({
  id: z.number().int(),
  start_date: z.string(),
  name: z.string().nullish(),
  type: z.string().nullish(),
  sport_type: z.string().nullish(),
  distance: number,
  moving_time: number,
  elapsed_time: number,
  total_elevation_gain: number,
  athlete: z.looseObject({ id: z.number() }).nullish()
});
const stateSchema = z.object({
  through: z.number(),
  seen: z.array(z.tuple([z.string(), z.number()]))
});

// https://developers.strava.com/docs/reference/#api-Activities-getLoggedInAthleteActivities
export const athleteActivities = triggerGroup(spec, {
  key: 'athlete_activities',
  name: 'Athlete Activities',
  description: 'Watch for new activities of the connected athlete.',
  eventSchema: activity
})
  .routingMatchers(async ctx => [
    { connection: String(ctx.auth.athleteId ?? seenEntryKey(ctx.auth.token)) }
  ])
  .polling({
    // Strava's daily read limit is shared by every athlete of the API app.
    intervalSeconds: 3600,
    pollEvents: async ctx => {
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(stateSchema, ctx.input.state, 'Invalid Strava poll state.');
      const now = Date.now();
      const after = Math.floor(((state?.through ?? now) - lookback) / 1000);
      const client = new Client({ token: ctx.auth.token });
      const seen = new Map(state?.seen);
      const events: { payload: z.infer<typeof activity>; idempotencyKey: string }[] = [];

      for (let page = 1; ; page++) {
        // Up to 10 pages of activities, plus the empty page that ends the list.
        if (page > 11)
          throw createApiServiceError('Strava activities exceeded the page limit.');
        const rows = parseWithServiceError(
          z.array(activity),
          await client.listAthleteActivities({ after, page, perPage: 100 }),
          'Strava returned an invalid activity list.'
        );
        for (const row of rows) {
          const key = String(row.id);
          if (seen.has(key)) continue;
          seen.set(key, Date.parse(row.start_date));
          if (state) events.push({ payload: row, idempotencyKey: key });
        }
        // Strava can return a short page before the last one, so only an empty page ends
        // the list: https://developers.strava.com/docs/#Pagination
        if (rows.length === 0) break;
      }

      return {
        events,
        updatedState: {
          through: now,
          seen: [...seen].filter(([, at]) => at >= now - lookback - day)
        }
      };
    }
  })
  .build();

export const activityCreated = SlateTrigger.create(spec, {
  key: 'activity_created',
  name: 'Activity Created',
  description: 'Runs when a new activity appears for the connected athlete.'
})
  .triggerGroup(athleteActivities)
  .scopes({ AND: [{ OR: ['activity:read', 'activity:read_all'] }] })
  .input(activity)
  .output(
    z.object({
      activityId: z.number(),
      athleteId: z.number().nullable(),
      name: z.string().nullable(),
      sportType: z.string().nullable(),
      startDate: z.string(),
      distanceMeters: z.number().nullable(),
      movingTimeSeconds: z.number().nullable(),
      elapsedTimeSeconds: z.number().nullable(),
      totalElevationGainMeters: z.number().nullable()
    })
  )
  .eventAttributes(['activityId', 'sportType'])
  .matches(value => activity.safeParse(value).success)
  .map(async ({ input }) => ({
    type: 'activity.created',
    id: String(input.id),
    output: {
      activityId: input.id,
      athleteId: input.athlete?.id ?? null,
      name: input.name ?? null,
      sportType: input.sport_type ?? input.type ?? null,
      startDate: input.start_date,
      distanceMeters: input.distance ?? null,
      movingTimeSeconds: input.moving_time ?? null,
      elapsedTimeSeconds: input.elapsed_time ?? null,
      totalElevationGainMeters: input.total_elevation_gain ?? null
    }
  }))
  .build();
