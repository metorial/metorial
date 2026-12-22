import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { createLookerClient } from '../lib/client';
import { resolveLookerInstanceUrl } from '../lib/instance-url';
import { spec } from '../spec';

const id = z.string().min(1);
const date = z.iso.datetime({ offset: true });
const ownerSchema = z.object({ id });
const planSchema = z.object({
  id,
  name: z.string().nullish(),
  last_run_at: date.nullish(),
  last_run_status: z.string().nullish()
});
const outputSchema = z.object({
  scheduledPlanId: id,
  name: z.string().nullable(),
  lastRunAt: date,
  status: z.string().nullable()
});
const eventSchema = outputSchema.extend({ eventId: id });
const maxPlans = 1000;
const checkpoint = z.object({
  instance: z.string().min(1),
  ownerId: id,
  activatedAt: z.number().int().nonnegative(),
  latest: z.array(z.tuple([id, z.number().int()])).max(maxPlans)
});

const connection = (
  config: { instanceUrl?: unknown },
  auth: { token: string; authenticatedInstanceUrl?: string }
) => ({
  client: createLookerClient(config, auth),
  instance: resolveLookerInstanceUrl({
    authenticatedInstanceUrl: auth.authenticatedInstanceUrl,
    legacyConfigInstanceUrl: config.instanceUrl
  })
});
const getOwner = async (client: ReturnType<typeof createLookerClient>) =>
  parseWithServiceError(ownerSchema, await client.getCurrentUser(), 'Invalid Looker user.').id;

// https://docs.cloud.google.com/looker/docs/reference/looker-api/latest/methods/ScheduledPlan/all_scheduled_plans
export const scheduledPlanEvents = triggerGroup(spec, {
  key: 'scheduled_plan_runs',
  name: 'Scheduled Plan Runs',
  description: 'Watch the latest run of each scheduled plan you own.',
  eventSchema
})
  .routingMatchers(async ({ config, auth }) => {
    const { client, instance } = connection(config, auth);
    return [{ instance, ownerId: await getOwner(client) }];
  })
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { client, instance } = connection(ctx.config, ctx.auth);
      const ownerId = await getOwner(client);
      const prior =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'Invalid Looker run checkpoint.'
            );
      if (prior && (prior.instance !== instance || prior.ownerId !== ownerId))
        throw createApiServiceError(
          'The Looker run checkpoint belongs to a different account.'
        );

      const observedAt = Date.now();
      const activatedAt = prior?.activatedAt ?? observedAt;
      const plans = parseWithServiceError(
        planSchema.array().max(maxPlans),
        await client.listScheduledPlans({ fields: 'id,name,last_run_at,last_run_status' }),
        'Expected details for at most 1,000 Looker scheduled plans.'
      );
      const previous = new Map(prior?.latest);
      const latest = new Map<string, number>();
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      const planIds = new Set<string>();
      for (const plan of plans) {
        if (planIds.has(plan.id))
          throw createApiServiceError('Looker returned duplicate scheduled plan IDs.');
        planIds.add(plan.id);
        const before = previous.get(plan.id);
        const timestamp = plan.last_run_at ? Date.parse(plan.last_run_at) : undefined;
        // A newly visible or reappearing plan has no trusted prior observation.
        // Remember even plans with no run yet, so their first subsequent run is emitted.
        const baseline = before ?? observedAt;
        latest.set(plan.id, Math.max(baseline, timestamp ?? baseline));
        if (
          before === undefined ||
          !plan.last_run_at ||
          timestamp === undefined ||
          timestamp <= before
        )
          continue;

        const eventId = JSON.stringify([instance, plan.id, timestamp]);
        events.push({
          idempotencyKey: eventId,
          payload: {
            eventId,
            scheduledPlanId: plan.id,
            name: plan.name ?? null,
            lastRunAt: plan.last_run_at,
            status: plan.last_run_status ?? null
          }
        });
      }
      return { events, updatedState: { instance, ownerId, activatedAt, latest: [...latest] } };
    }
  })
  .build();

export const scheduledPlanRunObserved = SlateTrigger.create(spec, {
  key: 'scheduled_plan_run_observed',
  name: 'Scheduled Plan Run Observed',
  description: 'Runs when Looker reports a newer run for one of your scheduled plans.'
})
  .triggerGroup(scheduledPlanEvents)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['scheduledPlanId', 'status'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ({ input: { eventId, ...output } }) => ({
    type: 'scheduled_plan.run_observed',
    id: eventId,
    output
  }))
  .build();
