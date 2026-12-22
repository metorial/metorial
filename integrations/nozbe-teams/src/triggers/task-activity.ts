import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const objectId = z.string().regex(/^[A-Za-z0-9]{16}$/);
const clock = z.number().int().nonnegative().max(8_640_000_000_000_000);
const checkpoint = z
  .object({
    through: clock,
    pending: z.object({ end: clock, sliceEnd: clock }).optional()
  })
  .refine(
    value =>
      !value.pending ||
      (value.through < value.pending.sliceEnd && value.pending.sliceEnd <= value.pending.end)
  );
const eventSchema = z.object({
  id: objectId,
  task_id: objectId,
  author_id: objectId,
  created_at: clock,
  change: z.string().min(1)
});
const limit = 100;
const page = z.array(eventSchema).max(limit);
const budget = 8;

export let taskActivity = triggerGroup(spec, {
  key: 'task_activity',
  name: 'Task Activity',
  description: 'Read activity recorded for tasks the Nozbe API token can access.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let now = Date.now();
      let end = now - 60_000;
      if (ctx.input.state === null) return { events: [], updatedState: { through: now } };
      let { through, pending } = parseWithServiceError(
        checkpoint,
        ctx.input.state,
        'Invalid Nozbe task activity checkpoint.'
      );
      if (!pending && end <= through) return { events: [] };
      end = pending?.end ?? end;
      let sliceEnd = pending?.sliceEnd ?? end;
      let client = new Client(ctx.auth);
      for (let attempt = 0; attempt < budget; attempt++) {
        let rows = parseWithServiceError(
          page,
          await client.listTaskEvents({
            fields: 'id,task_id,author_id,created_at,change',
            'created_at[gt]': through,
            'created_at[lte]': sliceEnd,
            sortBy: 'created_at,id',
            limit
          }),
          'Invalid Nozbe task activity page.'
        );
        if (rows.some(row => row.created_at <= through || row.created_at > sliceEnd))
          throw createApiServiceError(
            'Nozbe returned activity outside the requested time range.'
          );
        if (rows.length === limit) {
          if (sliceEnd - through === 1)
            throw createApiServiceError(
              'The Nozbe activity page is full at one timestamp; progress was not advanced.'
            );
          sliceEnd = through + Math.floor((sliceEnd - through) / 2);
          continue;
        }
        let unique = [...new Map(rows.map(row => [row.id, row])).values()];
        return {
          events: unique.map(payload => ({ payload, idempotencyKey: payload.id })),
          updatedState: {
            through: sliceEnd,
            ...(sliceEnd < end ? { pending: { end, sliceEnd: end } } : {})
          }
        };
      }
      return { events: [], updatedState: { through, pending: { end, sliceEnd } } };
    }
  })
  .routingMatchers(async ctx => {
    let teams = parseWithServiceError(
      z.array(z.object({ id: objectId })),
      await new Client(ctx.auth).listTeams({ fields: 'id', limit: 100 }),
      'Invalid Nozbe team list.'
    );
    return [...new Set(teams.map(team => team.id))].map(teamId => ({ teamId }));
  })
  .build();

export let taskEventRecorded = SlateTrigger.create(spec, {
  key: 'task_event_recorded',
  name: 'Task Activity Recorded'
})
  .triggerGroup(taskActivity)
  .input(eventSchema)
  .output(
    z.object({
      eventId: objectId,
      taskId: objectId,
      authorId: objectId,
      occurredAt: z.string(),
      change: z.string()
    })
  )
  .eventAttributes(['taskId', 'authorId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'task.activity_recorded',
    id: input.id,
    output: {
      eventId: input.id,
      taskId: input.task_id,
      authorId: input.author_id,
      occurredAt: new Date(input.created_at).toISOString(),
      change: input.change
    }
  }))
  .build();
