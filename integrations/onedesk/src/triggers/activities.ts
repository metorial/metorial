import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const maxSpanMs = 21_600_000;
const stateSchema = z.object({
  from: z.number().int().nonnegative(),
  spanMs: z.number().int().min(1).max(maxSpanMs).optional()
});
const activityType = z.enum(['created work item', 'created project']);
const outputSchema = z.object({
  activityType,
  creationDate: z.iso.datetime({ offset: true }),
  itemExternalId: z.string().min(1),
  itemName: z.string().nullish(),
  itemType: z.string().nullish(),
  projectExternalId: z.string().nullish(),
  authorExternalId: z.string().nullish()
});
type Activity = z.infer<typeof outputSchema>;
const activityId = (activity: Activity) =>
  JSON.stringify([activity.activityType, activity.itemExternalId]);

export const activityEvents = triggerGroup(spec, {
  key: 'activities',
  name: 'Creation Events',
  eventSchema: outputSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      if (ctx.auth.authMethod !== 'api_key') {
        throw createApiServiceError('OneDesk triggers require a Public API key connection.', {
          reason: 'unsupported_auth'
        });
      }
      if (ctx.input.state == null) return { events: [], updatedState: { from: Date.now() } };
      const state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'Invalid OneDesk polling state.'
      );
      let { from } = state;
      let spanMs = state.spanMs ?? maxSpanMs;
      const retainedFrom = Date.now() - 30 * 86_400_000;
      if (from < retainedFrom) {
        ctx.warn({
          message: 'OneDesk only retains activity history for 30 days.',
          reason: 'onedesk_activity_history_expired'
        });
        // Keep the learned span even if the retention edge has moved since the last run.
        from = retainedFrom;
      }
      const availableUntil = Date.now() - 120_000;
      if (availableUntil <= from) return { events: [] };
      const client = new Client(ctx.auth);
      const events = new Map<string, Activity>();
      for (let reads = 0; reads < 5 && from < availableUntil; reads++) {
        const until = Math.min(availableUntil, from + spanMs);
        const { rows, total } = await client.searchActivities({
          properties: [
            {
              property: 'creationTime',
              operation: 'GT',
              value: new Date(from).toISOString()
            },
            { property: 'creationTime', operation: 'LE', value: new Date(until).toISOString() }
          ],
          isAsc: true,
          limit: 50,
          offset: 0
        });
        if (rows.length !== Math.min(total, 50)) {
          throw createApiServiceError('OneDesk returned inconsistent activity pagination.');
        }
        if (total > rows.length) {
          if (until - from === 1) {
            ctx.warn({
              message:
                'A single millisecond contains more activities than OneDesk can return on one page.',
              reason: 'onedesk_activity_window_too_dense'
            });
            spanMs = 1;
            break;
          }
          spanMs = Math.floor((until - from) / 2);
          continue;
        }
        for (const row of rows) {
          if (!activityType.safeParse(row.activityType).success) continue;
          const activity = parseWithServiceError(
            outputSchema,
            row,
            'Invalid OneDesk creation activity.'
          );
          const time = Date.parse(activity.creationDate);
          if (time > from && time <= until) events.set(activityId(activity), activity);
        }
        from = until;
        if (rows.length <= 12) spanMs = Math.min(maxSpanMs, spanMs * 2);
      }
      return {
        events: [...events].map(([idempotencyKey, payload]) => ({ payload, idempotencyKey })),
        updatedState: { from, spanMs }
      };
    }
  })
  // The key-scoped activity search emits only to the polling instance that ran it.
  .routingMatchers(async () => [])
  .build();

const creationTrigger = (
  key: string,
  name: string,
  description: string,
  type: string,
  providerType: Activity['activityType']
) =>
  SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(activityEvents)
    .authMethods(['api_key'])
    .input(outputSchema)
    .output(outputSchema)
    .eventAttributes(['itemExternalId', 'itemType', 'projectExternalId'])
    .matches(payload => {
      const result = outputSchema.safeParse(payload);
      return result.success && result.data.activityType === providerType;
    })
    .map(async ({ input }) => ({ type, id: activityId(input), output: input }))
    .build();

export const workItemCreated = creationTrigger(
  'work_item_created',
  'Work Item Created',
  'Runs when a ticket, task, or other work item is created in OneDesk.',
  'work_item.created',
  'created work item'
);
export const projectCreated = creationTrigger(
  'project_created',
  'Project Created',
  'Runs when a project is created in OneDesk.',
  'project.created',
  'created project'
);
