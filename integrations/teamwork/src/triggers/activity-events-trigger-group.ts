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
import { TeamworkClient } from '../lib/client';
import { spec } from '../spec';

const second = 1_000;
const minute = 60 * second;
const overlap = 30 * minute;
const pageSize = 50;
const maxRequests = 31;
const maxSeen = 10_000;
const id = z.string().regex(/^[1-9]\d*$/);
const apiId = z.union([z.number().int().positive(), id]).transform(String);
const activityFields = {
  dateTime: z.iso.datetime({ offset: true }),
  activityType: z.string().min(1),
  latestActivityType: z.string().nullish(),
  itemType: z.string().nullish()
};
const activitySchema = z.object({
  ...activityFields,
  id: apiId,
  itemId: apiId.nullish(),
  projectId: apiId.nullish(),
  // The v3 feed names the item type `type`.
  type: z.string().nullish()
});
const outputSchema = z.object({
  ...activityFields,
  id,
  itemId: id.nullish(),
  projectId: id.nullish(),
  accountId: id
});
const eventSchema = outputSchema.extend({ event: z.literal('project.activity_recorded') });
const accountSchema = z.object({ STATUS: z.literal('OK'), account: z.object({ id: apiId }) });
const pageSchema = z.object({
  activities: z.array(activitySchema),
  meta: z.object({ page: z.object({ pageOffset: z.literal(0), hasMore: z.boolean() }) })
});
const stateSchema = z.object({
  accountId: id,
  through: z.number().int().nonnegative().multipleOf(second),
  seen: z.array(seenEntrySchema).max(maxSeen)
});

let connectedAccount = async (client: TeamworkClient) =>
  parseWithServiceError(
    accountSchema,
    await client.getActivityAccount(),
    'Teamwork did not return the connected account.'
  ).account;

let eventIdentity = ({ event, accountId, id }: z.infer<typeof eventSchema>) =>
  `${event}:${accountId}:${id}`;

let utcSecond = (at: number) => new Date(at).toISOString().replace('.000Z', 'Z');

export let activityEvents = triggerGroup(spec, {
  key: 'activity_events',
  name: 'Activity Events',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved Teamwork activity checkpoint is invalid.'
            );
      let client = new TeamworkClient(ctx.auth);
      let account = await connectedAccount(client);
      if (state && account.id !== state.accountId) {
        throw createApiServiceError(
          'The Teamwork connection no longer belongs to the saved account.'
        );
      }

      let readyThrough = Math.floor((Date.now() - 2 * minute) / second) * second;
      if (state && readyThrough <= state.through) return { events: [] };
      let from = (state?.through ?? readyThrough) - overlap;
      let through = Math.min(readyThrough, (state?.through ?? readyThrough) + 60 * minute);
      let seen = new Map(state?.seen.map(entry => [entry.key, entry]));
      let events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let pending: [number, number][] = [[from, through]];
      let requests = 0;

      while (pending.length) {
        if (++requests > maxRequests) {
          throw createApiServiceError(
            'The Teamwork activity window exceeded the request limit.'
          );
        }
        let [start, end] = pending.pop()!;
        let response = parseWithServiceError(
          pageSchema,
          await client.listProjectActivityWindow({
            // Pad the lower bound so both inclusive and exclusive API ranges
            // include rows on our local half-open interval's left boundary.
            startDate: utcSecond(start - second),
            endDate: utcSecond(end),
            pageSize
          }),
          'Teamwork returned an invalid first page of project activity.'
        );
        // A later offset page can shift as feed rows appear or disappear.
        // Only a first page explicitly marked complete can advance the window.
        if (response.meta.page.hasMore) {
          let midpoint = start + Math.floor((end - start) / (2 * second)) * second;
          if (midpoint <= start) {
            throw createApiServiceError(
              'Teamwork project activity is too dense to read one second completely.'
            );
          }
          pending.push([midpoint, end], [start, midpoint]);
          continue;
        }
        let ids = new Set<string>();
        for (let { type, ...activity } of response.activities) {
          if (ids.has(activity.id)) {
            throw createApiServiceError('Teamwork returned a repeated project activity ID.');
          }
          ids.add(activity.id);
          let at = Date.parse(activity.dateTime);
          if (at < start || at >= end) continue;
          let payload = {
            ...activity,
            itemType: type ?? activity.itemType,
            accountId: account.id,
            event: 'project.activity_recorded' as const
          };
          let idempotencyKey = eventIdentity(payload);
          let key = seenEntryKey(idempotencyKey);
          if (seen.has(key)) continue;
          seen.set(key, { key, at });
          if (state) events.push({ payload, idempotencyKey });
        }
      }
      return {
        events,
        updatedState: {
          accountId: account.id,
          through,
          seen: pruneSeenEntries(seen.values(), {
            cutoff: through - overlap,
            maxEntries: maxSeen,
            onOverflow: dropped =>
              ctx.warn(`teamwork_activity_seen_limit: dropped ${dropped} entries`)
          })
        }
      };
    }
  })
  .routingMatchers(async ctx => [
    { accountId: (await connectedAccount(new TeamworkClient(ctx.auth))).id }
  ])
  .build();

export let projectActivityRecorded = SlateTrigger.create(spec, {
  key: 'project_activity_recorded',
  name: 'Project Activity Recorded'
})
  .triggerGroup(activityEvents)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['id', 'accountId', 'projectId', 'activityType'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { event, ...output } }) => ({
    type: event,
    id: eventIdentity({ event, ...output }),
    output
  }))
  .build();
