import {
  createApiServiceError,
  getUpstreamErrorStatus,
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

let overlapMs = 60 * 60 * 1000;
let listLimit = 50;
let stateLimit = 500;
let pendingLimit = 100;
let lookupLimit = 10;
let statusSchema = z.enum(['SUCCESS', 'ERROR']);
let finishedAtSchema = z.iso.datetime({ offset: true });
let eventSchema = z.object({
  taskId: z.string().min(1),
  conversionType: z.string().min(1),
  status: statusSchema,
  finishedAt: finishedAtSchema.nullable().describe('Provider finish time, when available.'),
  observedAt: z.iso.datetime().optional().describe('Time the outcome was observed.'),
  resultFileId: z.string().nullable(),
  error: z.string().nullable()
});
let pendingSchema = z.object({
  id: z.string().min(1),
  type: z.string().min(1)
});
let stateSchema = z.object({
  account: z.string().min(1),
  activatedAt: z.number().int().nonnegative(),
  checkedAt: z.number().int().nonnegative(),
  seen: z.array(seenEntrySchema).max(stateLimit),
  pending: z.array(pendingSchema).max(pendingLimit).default([])
});
type TaskEvent = z.infer<typeof eventSchema>;
type PendingTask = z.infer<typeof pendingSchema>;
let eventId = (taskId: string) => `task:${taskId}:finished`;
let getAccount = async (client: Client) => (await client.getUserInfo()).email.toLowerCase();

export let tasks = triggerGroup(spec, {
  key: 'tasks',
  name: 'Conversion Tasks',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let now = Date.now();
      let client = new Client(ctx.auth);
      let account = await getAccount(client);
      let previous =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved task checkpoint is invalid.'
            );
      if (
        previous &&
        (previous.account !== account || previous.activatedAt > previous.checkedAt)
      ) {
        throw createApiServiceError(
          'The saved task checkpoint does not match this Conversion Tools account.'
        );
      }
      if (previous && now < previous.checkedAt) return { events: [] };
      let rows = await client.listTaskOutcomes();
      if (rows.length > listLimit) {
        throw createApiServiceError(
          'Conversion Tools returned more tasks than its documented list limit.'
        );
      }
      let state = previous ?? {
        account,
        activatedAt: now,
        checkedAt: now,
        seen: [],
        pending: []
      };
      let floor = Math.max(state.activatedAt, state.checkedAt - overlapMs);
      let seen = new Map(state.seen.map(entry => [entry.key, entry]));
      let pending = new Map(state.pending.map(task => [task.id, task]));
      let listedIds = new Set(rows.map(row => row.id));
      let displaced = [...pending.values()].filter(task => !listedIds.has(task.id));
      // Move checked tasks to the back so an older running job cannot starve the rest.
      let nextPending = new Map(displaced.slice(lookupLimit).map(task => [task.id, task]));
      let events: { payload: TaskEvent; idempotencyKey: string }[] = [];
      let observedAt = new Date(now).toISOString();
      let emit = (payload: TaskEvent, at: number) => {
        let idempotencyKey = eventId(payload.taskId);
        let key = seenEntryKey(idempotencyKey);
        if (seen.has(key)) return;
        events.push({ payload, idempotencyKey });
        seen.set(key, { key, at });
      };
      let listedPending = new Map<string, PendingTask>();
      let terminalIds = new Set<string>();
      let invalidFinishedAt = false;
      for (let row of rows) {
        if (row.status !== 'SUCCESS' && row.status !== 'ERROR') {
          if (!terminalIds.has(row.id)) {
            listedPending.set(row.id, { id: row.id, type: row.type });
          }
          continue;
        }
        terminalIds.add(row.id);
        listedPending.delete(row.id);
        let finishedAt = finishedAtSchema.safeParse(row.dateFinished);
        let finishedAtMs = finishedAt.success ? Date.parse(finishedAt.data) : Number.NaN;
        let recordedFinish =
          finishedAt.success && Number.isFinite(finishedAtMs) ? finishedAt.data : null;
        if (recordedFinish === null) {
          if (row.dateFinished != null) invalidFinishedAt = true;
          // A saved pending observation proves this is a transition, even without a timestamp.
          if (!pending.has(row.id)) continue;
        }
        let at = recordedFinish === null ? now : finishedAtMs;
        if (at > now) {
          if (pending.has(row.id)) listedPending.set(row.id, { id: row.id, type: row.type });
          continue;
        }
        if (recordedFinish !== null && at <= floor) continue;
        emit(
          {
            taskId: row.id,
            conversionType: row.type,
            status: row.status,
            finishedAt: recordedFinish,
            observedAt,
            resultFileId: row.fileResult?.id ?? null,
            error: row.error ?? null
          },
          at
        );
      }
      if (displaced.length) {
        ctx.warn({
          reason: 'conversion_tools_pending_tasks_displaced',
          message:
            'Tracked conversions left the recent-task list; checking their individual status.'
        });
      }
      for (let task of displaced.slice(0, lookupLimit)) {
        let status: Awaited<ReturnType<Client['getTaskOutcome']>>;
        try {
          status = await client.getTaskOutcome(task.id);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
          ctx.warn({
            reason: 'conversion_tools_pending_task_missing',
            message: 'A tracked conversion is no longer available from Conversion Tools.'
          });
          continue;
        }
        if (status.status === 'PENDING' || status.status === 'RUNNING') {
          nextPending.set(task.id, task);
          continue;
        }
        emit(
          {
            taskId: task.id,
            conversionType: task.type,
            status: status.status,
            finishedAt: null,
            observedAt,
            resultFileId: status.file_id,
            error: status.error
          },
          now
        );
      }
      for (let [id, task] of listedPending) nextPending.set(id, task);
      if (nextPending.size > pendingLimit) {
        ctx.warn({
          reason: 'conversion_tools_pending_tracking_full',
          message:
            'The 100-task tracking limit was reached; some pending conversions may be missed.'
        });
      }
      if (invalidFinishedAt) {
        ctx.warn({
          reason: 'conversion_tools_task_finished_at_invalid',
          message: 'A finished conversion was missing a usable finish timestamp.'
        });
      }
      if (
        previous &&
        rows.length === listLimit &&
        rows.every(row => !row.dateCreated || Date.parse(row.dateCreated) > previous.checkedAt)
      ) {
        ctx.warn({
          reason: 'conversion_tools_task_poll_window_full',
          message: 'The 50-task limit may hide conversions that finished since the last check.'
        });
      }
      return {
        events,
        updatedState: {
          ...state,
          checkedAt: now,
          pending: [...nextPending.values()].slice(0, pendingLimit),
          seen: pruneSeenEntries(seen.values(), {
            cutoff: now - overlapMs,
            maxEntries: stateLimit
          })
        }
      };
    }
  })
  .routingMatchers(async ({ auth }) => [{ account: await getAccount(new Client(auth)) }])
  .build();

export let taskTriggers = (
  [
    ['SUCCESS', 'task_succeeded', 'Task Succeeded', 'task.succeeded'],
    ['ERROR', 'task_failed', 'Task Failed', 'task.failed']
  ] as const
).map(([status, key, name, type]) =>
  SlateTrigger.create(spec, {
    key,
    name,
    description: `Triggers when a conversion ${status === 'SUCCESS' ? 'succeeds' : 'fails'}.`
  })
    .triggerGroup(tasks)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['taskId', 'conversionType', 'status'])
    .matches(payload => {
      let parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.status === status;
    })
    .map(async ({ input }) => ({ type, id: eventId(input.taskId), output: input }))
    .build()
);
