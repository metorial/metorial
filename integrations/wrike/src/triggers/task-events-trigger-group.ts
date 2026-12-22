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
import { WrikeClient } from '../lib/client';
import { spec } from '../spec';

const minute = 60_000;
const overlap = 30 * minute;
const pageSize = 1_000;
const maxRequests = 31;
const second = 1_000;
const maxSeen = 10_000;
const timestamp = z.iso.datetime({ offset: true });
const id = z.string().min(1);
const taskSchema = z.object({
  id,
  accountId: id,
  title: z.string(),
  status: z.string(),
  parentIds: z.array(id).optional(),
  createdDate: timestamp,
  permalink: z.string().optional()
});
const eventSchema = taskSchema.extend({ event: z.literal('task.created') });
const accountSchema = z.object({ id });
const pageSchema = z.object({
  data: z.array(taskSchema),
  nextPageToken: z.string().min(1).nullish()
});
const stateSchema = z.object({
  accountId: id,
  through: z.number().int().nonnegative().multipleOf(second),
  seen: z.array(seenEntrySchema).max(maxSeen)
});

let utcSecond = (at: number) => new Date(at).toISOString().replace('.000Z', 'Z');

export let taskEvents = triggerGroup(spec, {
  key: 'task_events',
  name: 'Task Events',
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
              'The saved Wrike task checkpoint is invalid.'
            );
      let client = new WrikeClient(ctx.auth);
      let account = parseWithServiceError(
        accountSchema,
        await client.getAccount(),
        'Wrike did not return the connected account.'
      );
      if (state && account.id !== state.accountId) {
        throw createApiServiceError(
          'The Wrike connection no longer belongs to the saved account.'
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
          throw createApiServiceError('The Wrike task window exceeded the request limit.');
        }
        let [start, end] = pending.pop()!;
        let response = parseWithServiceError(
          pageSchema,
          await client.getTasks({
            createdDate: {
              // Keep the local start boundary even if Wrike excludes the
              // provided start. The local timestamp check removes the padding.
              start: utcSecond(start - second),
              end: utcSecond(end)
            },
            pageSize,
            subTasks: true
          }),
          'Wrike returned an invalid task page.'
        );
        // The continuation token is only an offset. Do not mix pages that can
        // shift independently; split by creation time and discard the probe.
        if (response.nextPageToken || response.data.length >= pageSize) {
          let midpoint = start + Math.floor((end - start) / (2 * second)) * second;
          if (midpoint <= start) {
            throw createApiServiceError(
              'Wrike creation times are too dense to read one second completely.'
            );
          }
          pending.push([midpoint, end], [start, midpoint]);
          continue;
        }
        for (let task of response.data) {
          if (task.accountId !== account.id) {
            throw createApiServiceError('Wrike returned a task from a different account.');
          }
          let at = Date.parse(task.createdDate);
          if (at < start || at >= end) continue;
          let idempotencyKey = `task.created:${task.accountId}:${task.id}`;
          let key = seenEntryKey(idempotencyKey);
          if (seen.has(key)) continue;
          seen.set(key, { key, at });
          if (state)
            events.push({ payload: { ...task, event: 'task.created' }, idempotencyKey });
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
              ctx.warn(`wrike_task_seen_limit: dropped ${dropped} entries`)
          })
        }
      };
    }
  })
  .routingMatchers(async ctx => {
    let account = parseWithServiceError(
      accountSchema,
      await new WrikeClient(ctx.auth).getAccount(),
      'Wrike did not return the connected account.'
    );
    return [{ accountId: account.id }];
  })
  .build();

export let taskCreated = SlateTrigger.create(spec, {
  key: 'task_created',
  name: 'Task Created'
})
  .triggerGroup(taskEvents)
  .input(eventSchema)
  .output(taskSchema)
  .eventAttributes(['id', 'accountId', 'parentIds', 'status'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { event, ...output } }) => ({
    type: event,
    id: `${event}:${output.accountId}:${output.id}`,
    output
  }))
  .build();
