import { createHash } from 'node:crypto';
import { createApiServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { MonitoringClient } from '../lib/client';
import { parseMinerstatResponse } from '../lib/response';
import { spec } from '../spec';

const workerName = z.string().min(1).max(256);
const status = z.string().min(1).max(128);
const workerSnapshot = z.object({ workerName, status });
const maxWorkers = 5_000;
const checkpoint = z.object({
  account: z.string().regex(/^[a-f0-9]{64}$/),
  revision: z.number().int().nonnegative(),
  workers: z.array(workerSnapshot).max(maxWorkers)
});
const output = workerSnapshot.extend({
  previousStatus: status,
  observedAt: z.iso.datetime()
});
const eventSchema = output.extend({
  eventId: z.string().regex(/^[a-f0-9]{64}$/),
  kind: z.literal('worker.status.changed')
});
const workerSchema = z.object({ info: z.object({ status }) });
const workersSchema = z.record(workerName, workerSchema);
const failure = (reason: string, message: string) =>
  createApiServiceError(message, { reason: `minerstat_poll_${reason}` });
const accountMatcher = (accessKey: string) => ({
  account: createHash('sha256')
    .update('minerstat:worker-poll:')
    .update(accessKey)
    .digest('hex')
});

export const workerEvents = triggerGroup(spec, {
  key: 'worker_events',
  name: 'Worker Events',
  description: 'Watch changes to reported mining worker status.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      if (!ctx.auth.accessKey)
        throw failure(
          'missing_access_key',
          'Connect with a Minerstat monitoring access key to watch workers.'
        );
      const { account } = accountMatcher(ctx.auth.accessKey);
      const saved = ctx.input.state == null ? null : checkpoint.safeParse(ctx.input.state);
      if (saved && !saved.success)
        throw failure(
          'invalid_checkpoint',
          'The saved Minerstat worker checkpoint is invalid.'
        );
      const previous = saved?.data?.account === account ? saved.data : undefined;
      const entries = Object.entries(
        parseMinerstatResponse(
          workersSchema,
          await new MonitoringClient(ctx.auth).listWorkers()
        )
      );
      if (entries.length > maxWorkers)
        throw failure(
          'worker_limit',
          'Minerstat returned more than 5,000 workers; the checkpoint was not advanced.'
        );
      const workers = entries.map(([name, worker]) => ({
        workerName: name,
        status: worker.info.status
      }));
      const earlier = new Map(
        previous?.workers.map(worker => [worker.workerName, worker.status])
      );
      const revision = (previous?.revision ?? 0) + 1;
      const observedAt = new Date().toISOString();
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      for (const worker of workers) {
        const previousStatus = earlier.get(worker.workerName);
        // A newly visible or reappearing worker has no known prior status.
        if (previousStatus === undefined || previousStatus === worker.status) continue;
        const eventId = createHash('sha256')
          .update(
            JSON.stringify([
              account,
              revision,
              worker.workerName,
              previousStatus,
              worker.status
            ])
          )
          .digest('hex');
        events.push({
          payload: {
            ...worker,
            kind: 'worker.status.changed',
            eventId,
            previousStatus,
            observedAt
          },
          idempotencyKey: eventId
        });
      }
      return { events, updatedState: { account, revision, workers } };
    }
  })
  .routingMatchers(async ({ auth }) =>
    auth.accessKey ? [accountMatcher(auth.accessKey)] : []
  )
  .build();

export const workerStatusChanged = SlateTrigger.create(spec, {
  key: 'worker_status_changed',
  name: 'Worker Status Changed',
  description:
    'Receive a worker’s previous and current reported status when polling observes a change.'
})
  .triggerGroup(workerEvents)
  .input(eventSchema)
  .output(output)
  .eventAttributes(['workerName', 'status', 'previousStatus'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { kind, eventId, ...output } }) => ({
    type: kind,
    id: eventId,
    output
  }))
  .build();
