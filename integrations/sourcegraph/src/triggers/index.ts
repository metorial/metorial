import { assertNewPageToken, parseWithServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { fail } from '../lib/validation';
import { spec } from '../spec';

const pageSize = 100;
const pageLimit = 20;
const visibilityLag = 900_000;
const cursorSchema = z.string().min(1).max(8192);
const timestamp = z.number().int().nonnegative();
const closed = z.object({
  batchChangeId: z.string().min(1).max(256),
  closedAt: z.iso.datetime({ offset: true })
});
const checkpoint = z.object({
  instanceUrl: z.string().min(1),
  userId: z.string().min(1).max(256),
  through: timestamp,
  active: z.object({ until: timestamp, cursor: cursorSchema }).nullable()
});

const eventId = (event: z.infer<typeof closed>) =>
  `${event.batchChangeId}:${new Date(event.closedAt).toISOString()}`;

export const batchChangeEvents = triggerGroup(spec, {
  key: 'batch_changes',
  name: 'Batch Change Events',
  description: 'Watch visible Sourcegraph batch changes for closure.',
  eventSchema: closed
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const now = Date.now();
      const client = Client.forContext(ctx);
      const scope = await client.getBatchEventIdentity();
      if (ctx.input.state === null)
        return { events: [], updatedState: { ...scope, through: now, active: null } };

      const state = parseWithServiceError(
        checkpoint,
        ctx.input.state,
        'Invalid Sourcegraph batch change checkpoint.'
      );
      if (state.instanceUrl !== scope.instanceUrl || state.userId !== scope.userId)
        throw fail(
          'The batch change checkpoint does not match this Sourcegraph instance or user.'
        );
      if (state.active && state.active.until <= state.through)
        throw fail(
          'The Sourcegraph batch change checkpoint contains an invalid active window.'
        );

      // The list is ordered by immutable ID, not closedAt. Scan every state so
      // closing a row cannot change list membership behind a saved cursor.
      // A fixed horizon also leaves any mid-scan closure for the next window.
      const until = state.active?.until ?? now - visibilityLag;
      if (until <= state.through) return { events: [] };

      const events: { payload: z.infer<typeof closed>; idempotencyKey: string }[] = [];
      const batchIds = new Set<string>();
      let cursor = state.active?.cursor;
      const cursors = new Set(cursor === undefined ? [] : [cursor]);
      for (let index = 0; index < pageLimit; index++) {
        const { batchChanges: page } = await client.listBatchChangeEventPage(pageSize, cursor);
        if (page.nodes.length > pageSize)
          throw fail('Sourcegraph returned more batch changes than requested.');
        for (const row of page.nodes) {
          if (batchIds.has(row.id))
            throw fail('Sourcegraph repeated a batch change during polling.');
          batchIds.add(row.id);
          if (row.closedAt === null) continue;
          const at = Date.parse(row.closedAt);
          if (at <= state.through || at > until) continue;
          const payload = { batchChangeId: row.id, closedAt: row.closedAt };
          events.push({ payload, idempotencyKey: eventId(payload) });
        }
        if (!page.pageInfo.hasNextPage)
          return {
            events,
            updatedState: { ...scope, through: until, active: null }
          };

        const next = parseWithServiceError(
          cursorSchema,
          page.pageInfo.endCursor,
          'Sourcegraph omitted or returned an invalid next batch change cursor.'
        );
        assertNewPageToken(cursors, next, () =>
          fail('Sourcegraph repeated a batch change cursor.')
        );
        cursor = next;
        if (index === pageLimit - 1)
          return {
            events,
            updatedState: { ...scope, through: state.through, active: { until, cursor } }
          };
      }
      throw fail('The Sourcegraph batch change scan did not produce a checkpoint.');
    }
  })
  .routingMatchers(async ctx => [await Client.forContext(ctx).getBatchEventIdentity()])
  .build();

export const batchChangeClosed = SlateTrigger.create(spec, {
  key: 'batch_change_closed',
  name: 'Batch Change Closed',
  description: 'A visible Sourcegraph batch change was closed.'
})
  .triggerGroup(batchChangeEvents)
  .input(closed)
  .output(closed)
  .eventAttributes(['batchChangeId'])
  .matches(value => closed.safeParse(value).success)
  .map(async ({ input }) => ({
    type: 'batch_change.closed',
    id: eventId(input),
    output: input
  }))
  .build();
