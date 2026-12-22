import { createApiServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client, identifier } from '../lib/client';
import { execution } from '../lib/responses';
import { spec } from '../spec';

const id = z.string().regex(/^\d+$/);
const timestamp = z
  .number()
  .int()
  .positive()
  .max(8_640_000_000_000_000 - 1);
const selectionSchema = z.object({
  phantomId: id.describe('Phantom to watch. Find its ID with List Phantoms.')
});
const outputSchema = selectionSchema.extend({
  containerId: id,
  endedAt: timestamp.describe('Execution end time in Unix milliseconds.'),
  exitCode: z.number().int().optional(),
  exitMessage: z.string().optional(),
  status: z.string().optional()
});
const eventSchema = outputSchema.extend({ workspaceId: z.string().min(1) });
const pageSize = 101;
const maxPages = 20;
const overlapMs = 5 * 60 * 1000;
const checkpointSchema = selectionSchema.extend({
  workspaceId: z.string().min(1),
  startedAt: timestamp,
  through: timestamp,
  seen: z.array(z.object({ id, at: timestamp }))
});
const eventId = (event: z.infer<typeof eventSchema>) =>
  `phantombuster:${event.workspaceId}:${event.phantomId}:${event.containerId}`;
const workspace = async (client: Client) =>
  identifier((await client.fetchOrg()).id, 'Workspace ID');

export const executionEvents = triggerGroup(spec, {
  key: 'execution_events',
  name: 'Phantom Execution Events',
  description:
    'Watch completed runs of one Phantom without changing its notification settings.',
  selectionSchema,
  eventSchema
})
  .routingMatchers(async ({ auth }) => [{ workspaceId: await workspace(new Client(auth)) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { auth, input } = ctx;
      const selected = selectionSchema.safeParse(input.selection);
      if (!selected.success)
        throw createApiServiceError(
          'Select a Phantom to watch using its ID from List Phantoms.'
        );
      const { phantomId } = selected.data;
      const parsed = checkpointSchema.safeParse(input.state);
      if (input.state != null && !parsed.success)
        throw createApiServiceError('The saved Phantom execution checkpoint is invalid.');
      const client = new Client(auth);
      const workspaceId = await workspace(client);
      const through = Date.now();
      const prior = parsed.data;
      if (!prior) {
        await client.fetchAgent(phantomId);
        return {
          events: [],
          updatedState: { phantomId, workspaceId, startedAt: through, through, seen: [] }
        };
      }
      if (
        prior.phantomId !== phantomId ||
        prior.workspaceId !== workspaceId ||
        prior.through > through
      )
        throw createApiServiceError(
          'The saved checkpoint does not match the selected Phantom, workspace, or polling time.'
        );
      const from = Math.max(prior.startedAt, prior.through - overlapMs);
      const items = new Map<string, z.infer<typeof eventSchema>>();
      let boundary: number | undefined;
      let boundaryIds: string[] = [];
      for (let page = 1; ; page++) {
        // The API takes an exclusive date boundary and returns milliseconds.
        // Include the boundary timestamp again so the prior page can't cut a tie.
        const before =
          boundary === undefined ? undefined : new Date(boundary + 1).toISOString();
        const { containers, maxLimitReached } = await client.fetchContainerHistoryPage(
          phantomId,
          pageSize,
          before,
          'finalized'
        );
        const batch = containers.flatMap(row => {
          const run = execution(row);
          // endedAt is optional upstream, e.g. for launch errors. One such row must not block.
          if (run.endTimestamp === undefined) {
            ctx.warn('phantombuster_execution_without_end_time');
            return [];
          }
          if (run.phantomId !== undefined && run.phantomId !== phantomId)
            throw createApiServiceError(
              'PhantomBuster returned an execution for a different Phantom.'
            );
          const parsed = eventSchema.safeParse({
            workspaceId,
            phantomId,
            containerId: run.containerId,
            endedAt: run.endTimestamp,
            exitCode: run.exitCode,
            exitMessage: run.exitMessage,
            status: run.status
          });
          if (!parsed.success)
            throw createApiServiceError(
              'PhantomBuster returned an invalid finalized execution.'
            );
          return parsed.data;
        });
        const ids = new Map(batch.map(item => [item.containerId, item.endedAt]));
        if (
          containers.length > pageSize ||
          ids.size !== batch.length ||
          batch.some(
            (item, index) =>
              (boundary !== undefined && item.endedAt > boundary) ||
              (index > 0 && item.endedAt > batch[index - 1]!.endedAt)
          ) ||
          boundaryIds.some(id => ids.get(id) !== boundary)
        )
          throw createApiServiceError(
            'PhantomBuster returned an inconsistent execution history page.'
          );
        for (const item of batch) {
          const existing = items.get(item.containerId);
          if (existing && (item.endedAt !== boundary || existing.endedAt !== boundary))
            throw createApiServiceError(
              'PhantomBuster returned an execution outside its expected history page.'
            );
          items.set(item.containerId, item);
        }
        const oldest = batch.at(-1)?.endedAt;
        if (
          (!maxLimitReached && containers.length < pageSize) ||
          (oldest !== undefined && oldest < from)
        )
          break;
        if (oldest === undefined)
          throw createApiServiceError(
            'PhantomBuster marked an empty execution page as truncated.'
          );
        if (oldest === boundary)
          throw createApiServiceError(
            'Too many Phantom executions have the same end time to page safely. The checkpoint was kept for retry.'
          );
        if (page === maxPages)
          throw createApiServiceError(
            'The Phantom execution list exceeds the polling page limit. The checkpoint was kept for retry.'
          );
        boundary = oldest;
        boundaryIds = batch
          .filter(item => item.endedAt === boundary)
          .map(item => item.containerId);
      }
      const seen = new Map(prior.seen.map(entry => [entry.id, entry.at]));
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      for (const payload of [...items.values()].reverse()) {
        if (
          payload.endedAt < from ||
          payload.endedAt > through ||
          seen.has(payload.containerId)
        )
          continue;
        events.push({ payload, idempotencyKey: eventId(payload) });
        seen.set(payload.containerId, payload.endedAt);
      }
      return {
        events,
        updatedState: {
          ...prior,
          through,
          seen: [...seen]
            .filter(([, at]) => at >= through - overlapMs)
            .map(([id, at]) => ({ id, at }))
        }
      };
    }
  })
  .build();

export const executionFinished = SlateTrigger.create(spec, {
  key: 'execution_finished',
  name: 'Phantom Execution Finished',
  description: 'A watched Phantom finished, stopped, or timed out.'
})
  .triggerGroup(executionEvents)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['phantomId', 'containerId', 'exitCode', 'status'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { workspaceId, ...output } }) => ({
    type: 'execution.finished',
    id: eventId({ workspaceId, ...output }),
    output
  }))
  .build();
