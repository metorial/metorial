import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { SqsClient } from '../lib/client';
import { spec } from '../spec';

const HISTORY_LIMIT = 10;
const MAX_TASK_AGE_MS = 48 * 60 * 60_000; // AWS redrive runs for at most 36 hours.
const queueArn = z
  .string()
  .regex(/^arn:aws(?:-us-gov)?:sqs:[a-z]{2}(?:-[a-z]+)+-\d+:\d{12}:[\w-]{1,80}(?:\.fifo)?$/);
const terminalStatus = z.enum(['COMPLETED', 'FAILED', 'CANCELLED']);
const taskResult = z.object({
  status: z.string().min(1),
  sourceArn: queueArn.optional(),
  destinationArn: queueArn.nullish(),
  startedTimestamp: z.number().int().positive().max(8_640_000_000_000_000).optional(),
  approximateNumberOfMessagesMoved: z.number().int().nonnegative().optional(),
  approximateNumberOfMessagesToMove: z.number().int().nonnegative().optional(),
  failureReason: z.string().optional()
});
const selectionSchema = z.object({
  sourceArn: queueArn.describe('ARN of the dead-letter queue to monitor.')
});
const eventSchema = z.object({
  sourceArn: queueArn,
  destinationArn: queueArn.optional(),
  status: terminalStatus,
  startedAt: z.iso.datetime(),
  approximateNumberOfMessagesMoved: z.number().int().nonnegative().optional(),
  approximateNumberOfMessagesToMove: z.number().int().nonnegative().optional(),
  failureReason: z.string().optional()
});
const stateSchema = z.object({
  sourceArn: queueArn,
  enrolledAt: z.number().int().nonnegative(),
  oldestVisible: z.number().int().nonnegative(),
  seenStartedAt: z.array(z.number().int().positive()).max(100)
});

const eventId = (event: z.infer<typeof eventSchema>) =>
  `${event.sourceArn}:${event.startedAt}`;

export const redriveTaskEvents = triggerGroup(spec, {
  key: 'redrive_task_events',
  name: 'Dead-Letter Queue Redrive Events',
  description: 'Watch completed, failed, or cancelled redrive tasks on a dead-letter queue.',
  selectionSchema,
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { sourceArn } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Choose a valid dead-letter queue ARN.'
      );
      if (sourceArn.split(':')[3] !== ctx.config.region)
        throw createApiServiceError(
          'The dead-letter queue must be in the connected AWS region.'
        );

      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved redrive checkpoint is invalid.'
            );
      const previous = saved?.sourceArn === sourceArn ? saved : null;
      const now = Date.now();
      const enrolledAt = previous?.enrolledAt ?? now;
      const client = new SqsClient({ region: ctx.config.region, credentials: ctx.auth });
      // ListMessageMoveTasks is authorized on the exact source ARN. It does not receive messages.
      // https://docs.aws.amazon.com/AWSSimpleQueueService/latest/APIReference/API_ListMessageMoveTasks.html
      const { results } = await client.listMessageMoveTasks(sourceArn, HISTORY_LIMIT);
      const tasks = parseWithServiceError(
        z.array(taskResult).max(HISTORY_LIMIT),
        results,
        'SQS returned an invalid redrive task list.'
      );
      if (tasks.some(task => task.sourceArn !== undefined && task.sourceArn !== sourceArn))
        throw createApiServiceError('SQS returned a redrive task from another queue.');

      const startTimes = tasks.flatMap(task =>
        task.startedTimestamp === undefined ? [] : [task.startedTimestamp]
      );
      const oldestVisible = Math.max(
        previous?.oldestVisible ?? enrolledAt,
        now - MAX_TASK_AGE_MS,
        startTimes.length === HISTORY_LIMIT ? Math.min(...startTimes) : enrolledAt
      );
      const seen = new Set(
        (previous?.seenStartedAt ?? []).filter(time => time >= oldestVisible)
      );
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      for (const task of tasks) {
        const status = terminalStatus.safeParse(task.status);
        const time = task.startedTimestamp;
        if (
          !status.success ||
          time === undefined ||
          time <= enrolledAt ||
          time < oldestVisible ||
          seen.has(time)
        )
          continue;
        // AWS does not return TaskHandle for terminal tasks. Do not merge ambiguous same-ms rows.
        if (startTimes.filter(startTime => startTime === time).length !== 1) continue;
        const payload = {
          sourceArn,
          destinationArn: task.destinationArn ?? undefined,
          status: status.data,
          startedAt: new Date(time).toISOString(),
          approximateNumberOfMessagesMoved: task.approximateNumberOfMessagesMoved,
          approximateNumberOfMessagesToMove: task.approximateNumberOfMessagesToMove,
          failureReason: task.failureReason
        };
        seen.add(time);
        events.push({ payload, idempotencyKey: eventId(payload) });
      }
      if (seen.size > 100)
        throw createApiServiceError(
          'Too many recent redrive tasks to safely retain their event IDs.'
        );
      return {
        events,
        updatedState: { sourceArn, enrolledAt, oldestVisible, seenStartedAt: [...seen] }
      };
    }
  })
  // Poll results are owned by the instance that authorized the selected queue's ARN.
  .routingMatchers(async ctx => [
    {
      region: ctx.config.region,
      credentialId: createHash('sha256')
        .update(ctx.auth.accessKeyId)
        .digest('base64url')
        .slice(0, 16)
    }
  ])
  .build();

export const redriveTaskFinished = SlateTrigger.create(spec, {
  key: 'redrive_task_finished',
  name: 'Dead-Letter Queue Redrive Finished',
  description: 'Triggers when an observed redrive task completes, fails, or is cancelled.'
})
  .triggerGroup(redriveTaskEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['sourceArn', 'destinationArn', 'status'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ctx => ({
    type: 'redrive_task.finished',
    id: eventId(ctx.input),
    output: ctx.input
  }))
  .build();
