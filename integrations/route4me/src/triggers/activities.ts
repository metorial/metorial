import { createApiServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';
import { pollWindow } from './window';

const eventSchema = z.object({
  activityId: z.string(),
  activityType: z.string(),
  message: z.string().optional(),
  occurredAt: z.string(),
  routeId: z.string().optional(),
  routeName: z.string().optional(),
  routeDestinationId: z.string().optional(),
  destinationName: z.string().optional(),
  memberId: z.string().optional()
});
const text = z
  .union([z.string(), z.number().transform(String)])
  .nullish()
  .catch(undefined);
const row = z.looseObject({
  activity_id: z.string().min(1),
  activity_type: z.string().min(1),
  activity_timestamp: z.coerce.number().positive(),
  activity_message: text,
  route_id: text,
  route_name: text,
  route_destination_id: text,
  destination_name: text,
  member_id: text,
  member: z.looseObject({ member_id: text }).nullish().catch(undefined)
});
const limit = 100;

export const activityFeed = triggerGroup(spec, {
  key: 'activity_feed',
  name: 'Activity Feed',
  description: 'Routing activity across the Route4Me account.',
  eventSchema
})
  .routingMatchers(async ({ auth }) => [{ connection: seenEntryKey(auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const client = new Client(ctx.auth);
      return pollWindow({
        state: ctx.input.state,
        scope: seenEntryKey(ctx.auth.token),
        overlap: 6 * 60 * 60_000,
        pages: 30,
        read: async ({ from, cursor }) => {
          const offset = Number(cursor ?? 0);
          const response = await client.getActivities({
            limit,
            offset,
            start: Math.floor(from / 1000),
            // Team members' activities (drivers, dispatchers) are included only on request.
            // https://route4me.io/docs/#get-team-activities-on-a-route
            team: true
          });
          const results: unknown = response?.results;
          if (!Array.isArray(results))
            throw createApiServiceError('Route4Me returned an invalid activity feed.');
          const rows = results.flatMap(value => {
            const parsed = row.safeParse(value);
            if (!parsed.success) return [];
            const { data } = parsed;
            const at = data.activity_timestamp * 1000;
            return [
              {
                key: data.activity_id,
                at,
                payload: {
                  activityId: data.activity_id,
                  activityType: data.activity_type,
                  message: data.activity_message ?? undefined,
                  occurredAt: new Date(at).toISOString(),
                  routeId: data.route_id ?? undefined,
                  routeName: data.route_name ?? undefined,
                  routeDestinationId: data.route_destination_id ?? undefined,
                  destinationName: data.destination_name ?? undefined,
                  memberId: data.member_id ?? data.member?.member_id ?? undefined
                }
              }
            ];
          });
          // The feed is newest first.
          const more = results.length === limit && rows.some(entry => entry.at >= from);
          return { rows, next: more ? String(offset + limit) : undefined };
        }
      });
    }
  })
  .build();

export const activityRecorded = SlateTrigger.create(spec, {
  key: 'activity_recorded',
  name: 'Activity Recorded',
  description:
    'A routing activity was recorded, such as a visited stop, a late arrival, or a geofence entry.'
})
  .triggerGroup(activityFeed)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['activityType', 'routeId', 'memberId'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ({ input }) => ({
    type: 'activity.recorded',
    id: input.activityId,
    output: input
  }))
  .build();
