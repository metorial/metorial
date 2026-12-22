import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { FivetranClient } from '../lib/client';
import { spec } from '../spec';

const text = z.string().min(1);
const selection = z.object({
  connectionId: text.describe('Fivetran connection whose syncs you want to watch.')
});
const status = z.enum(['COMPLETED', 'FAILURE', 'CANCELED']);
const date = z.string().datetime({ offset: true });
const output = z.object({
  accountId: text,
  connectionId: text,
  syncId: text,
  startedAt: date,
  finishedAt: date,
  status,
  reason: z.string().nullish(),
  stages: z.record(z.string(), z.unknown())
});
const checkpoint = selection.extend({
  accountId: text,
  activated: z.number().int().nonnegative(),
  seen: z.array(z.object({ key: text, started: z.number().int().nonnegative() })).max(4000)
});
const day = 24 * 60 * 60_000;
const eventKey = (event: z.output<typeof output>) =>
  `${event.connectionId}:${event.syncId}:${event.status}`;

export const connectionSyncEvents = triggerGroup(spec, {
  key: 'connection_sync_events',
  name: 'Connection Sync Events',
  description: 'Watch completed, failed, and canceled syncs for a Fivetran connection.',
  selectionSchema: selection,
  eventSchema: output
})
  .selectionOptions({
    connectionId: {
      list: async ctx => {
        const cursor = parseWithServiceError(
          text.max(4096).nullish(),
          ctx.input.pageToken,
          'Invalid Fivetran connection page token.'
        );
        const result = await new FivetranClient(ctx.auth.token).listConnectionsPage(
          cursor ?? undefined
        );
        if (result.next_cursor && result.next_cursor === cursor)
          throw createApiServiceError('Fivetran repeated a connection page cursor.');
        const query = ctx.input.query?.toLowerCase().trim();
        return {
          options: result.items
            .filter(
              row =>
                !query ||
                [row.id, row.schema, row.service].some(value =>
                  value?.toLowerCase().includes(query)
                )
            )
            .map(row => ({
              value: row.id,
              label: row.schema || row.id,
              description: row.service
            })),
          nextPageToken: result.next_cursor ?? null
        };
      }
    }
  })
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const selected = parseWithServiceError(
        selection,
        ctx.input.selection,
        'Select a Fivetran connection.'
      );
      const client = new FivetranClient(ctx.auth.token);
      const { account_id: accountId } = await client.getAccount();
      const now = Date.now();
      const saved =
        ctx.input.state == null
          ? { ...selected, accountId, activated: now, seen: [] }
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'Invalid Fivetran sync checkpoint.'
            );
      if (saved.accountId !== accountId || saved.connectionId !== selected.connectionId)
        throw createApiServiceError(
          'The Fivetran account or selected connection has changed.'
        );
      // Fivetran requires a successful creation/activation probe before returning the hook.
      // Use authenticated history because the automatic callback cannot rely on a saved hook yet.
      const start = now - day;
      const seen = new Map(
        saved.seen.filter(row => row.started >= start).map(row => [row.key, row.started])
      );
      const events: { payload: z.output<typeof output>; idempotencyKey: string }[] = [];
      const cursors = new Set<string>();
      let cursor: string | undefined;
      for (let page = 0; page < 4; page++) {
        const result = await client.listSyncHistoryPage(
          selected.connectionId,
          new Date(start).toISOString(),
          new Date(now).toISOString(),
          cursor
        );
        for (const row of result.items) {
          if (!row.start || !row.end || !status.safeParse(row.status).success) continue;
          const started = Date.parse(row.start);
          const finished = Date.parse(row.end);
          if (!Number.isFinite(started) || !Number.isFinite(finished) || finished < started)
            throw createApiServiceError('Fivetran returned invalid terminal sync timestamps.');
          if (started < start || finished <= saved.activated || finished > now) continue;
          const payload = parseWithServiceError(
            output,
            {
              ...selected,
              accountId,
              syncId: row.sync_id,
              startedAt: row.start,
              finishedAt: row.end,
              status: row.status,
              reason: row.reason,
              stages: row.stages
            },
            'Invalid Fivetran sync history record.'
          );
          const key = eventKey(payload);
          if (!seen.has(key)) events.push({ payload, idempotencyKey: key });
          seen.set(key, started);
        }
        cursor = result.next_cursor;
        if (!cursor) {
          if (seen.size > 4000)
            throw createApiServiceError('Fivetran sync checkpoint exceeds 4,000 runs.');
          return {
            events,
            updatedState: {
              ...saved,
              seen: [...seen].map(([key, started]) => ({ key, started }))
            }
          };
        }
        if (cursors.has(cursor))
          throw createApiServiceError('Fivetran repeated a sync history cursor.');
        cursors.add(cursor);
      }
      throw createApiServiceError(
        'Fivetran sync history exceeded four pages; no checkpoint was advanced.'
      );
    }
  })
  .routingMatchers(async ctx => [
    { accountId: (await new FivetranClient(ctx.auth.token).getAccount()).account_id }
  ])
  .build();

export const triggers = (
  [
    ['sync_completed', 'Sync Completed', 'COMPLETED', 'sync.completed'],
    ['sync_failed', 'Sync Failed', 'FAILURE', 'sync.failed'],
    ['sync_canceled', 'Sync Canceled', 'CANCELED', 'sync.canceled']
  ] as const
).map(([key, name, outcome, type]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(connectionSyncEvents)
    .input(output)
    .output(output)
    .matches(payload => output.safeParse(payload).data?.status === outcome)
    .eventAttributes(['accountId', 'connectionId', 'syncId', 'status'])
    .map(async ({ input }) => ({ type, id: eventKey(input), output: input }))
    .build()
);
