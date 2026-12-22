import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { BeeminderClient } from '../lib/client';
import { spec } from '../spec';

const overlap = 5 * 60;
const eventSchema = z.object({
  kind: z.enum(['datapoint', 'goal_due']),
  goalSlug: z.string(),
  datapointId: z.string().optional(),
  value: z.number().optional(),
  timestamp: z.number().optional(),
  daystamp: z.string().optional(),
  comment: z.string().optional(),
  losedate: z.number().optional(),
  limsum: z.string().optional()
});
const datapointSchema = z.object({
  id: z.string().min(1),
  value: z.number().nullish(),
  timestamp: z.number().nullish(),
  daystamp: z.string().nullish(),
  comment: z.string().nullish(),
  updated_at: z.number().nullish()
});
const changesSchema = z.object({
  goals: z.array(
    z.object({ slug: z.string(), datapoints: z.array(datapointSchema).nullish() })
  )
});
const goalSchema = z.object({
  slug: z.string(),
  safebuf: z.number().nullish(),
  losedate: z.number().nullish(),
  limsum: z.string().nullish(),
  won: z.boolean().nullish()
});
const stateSchema = z.object({
  account: z.string(),
  since: z.number(),
  seen: z.array(z.tuple([z.string(), z.number()])),
  due: z.array(z.string())
});

export let goalActivity = triggerGroup(spec, {
  key: 'goal_activity',
  name: 'Goal Activity',
  eventSchema
})
  .routingMatchers(async ctx => [{ account: seenEntryKey(ctx.auth.username) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let account = seenEntryKey(ctx.auth.username);
      let saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved Beeminder activity checkpoint is invalid.'
            );
      let state = saved?.account === account ? saved : null;
      let now = Math.floor(Date.now() / 1000);
      let from = (state?.since ?? now) - overlap;
      let client = new BeeminderClient(ctx.auth);
      let changes = parseWithServiceError(
        changesSchema,
        await client.getUser({ diffSince: from, emaciated: true }),
        'Beeminder returned an invalid change list.'
      );
      let goals = parseWithServiceError(
        z.array(goalSchema),
        await client.getGoals(true),
        'Beeminder returned an invalid goal list.'
      );

      let seen = new Map(state?.seen);
      let events: { idempotencyKey: string; payload: z.infer<typeof eventSchema> }[] = [];
      for (let goal of changes.goals) {
        for (let point of goal.datapoints ?? []) {
          if (point.updated_at != null && point.updated_at < from) continue;
          let version = seenEntryKey(
            JSON.stringify([point.value, point.timestamp, point.comment, point.updated_at])
          );
          let key = `${point.id}:${version}`;
          if (seen.has(key)) continue;
          seen.set(key, point.updated_at ?? now);
          if (!state) continue;
          events.push({
            idempotencyKey: `${account}:datapoint:${key}`,
            payload: {
              kind: 'datapoint',
              goalSlug: goal.slug,
              datapointId: point.id,
              value: point.value ?? undefined,
              timestamp: point.timestamp ?? undefined,
              daystamp: point.daystamp ?? undefined,
              comment: point.comment ?? undefined
            }
          });
        }
      }

      let due: string[] = [];
      let previouslyDue = new Set(state?.due);
      for (let goal of goals) {
        if (goal.won || goal.safebuf == null || goal.safebuf > 0) continue;
        due.push(goal.slug);
        if (!state || previouslyDue.has(goal.slug)) continue;
        events.push({
          idempotencyKey: `${account}:goal_due:${goal.slug}:${goal.losedate ?? now}`,
          payload: {
            kind: 'goal_due',
            goalSlug: goal.slug,
            losedate: goal.losedate ?? undefined,
            limsum: goal.limsum ?? undefined
          }
        });
      }

      return {
        events,
        updatedState: {
          account,
          since: now,
          seen: [...seen].filter(([, at]) => at >= now - overlap),
          due
        }
      };
    }
  })
  .build();

let activityTrigger = (
  key: string,
  name: string,
  description: string,
  kind: 'datapoint' | 'goal_due',
  type: string
) =>
  SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(goalActivity)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['goalSlug'])
    .matches(payload => {
      let parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.kind === kind;
    })
    .map(async ({ input }) => ({
      type,
      id: input.datapointId ?? `${input.goalSlug}:${input.losedate}`,
      output: input
    }))
    .build();

export let datapointSaved = activityTrigger(
  'datapoint_saved',
  'Datapoint Added or Updated',
  'A datapoint is added to or edited on any goal.',
  'datapoint',
  'datapoint.saved'
);

export let goalDue = activityTrigger(
  'goal_due',
  'Goal Due Today',
  'A goal runs out of safety buffer and will derail unless data is added.',
  'goal_due',
  'goal.due'
);
