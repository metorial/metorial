import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { ControlPlaneClient } from '../lib/client';
import { spec } from '../spec';

const connectionId = z.string().regex(/^[A-Za-z0-9_-]+$/);
const selection = z.object({
  connectionId: connectionId.describe(
    'Reverse ETL connection ID from the connection’s Settings tab.'
  )
});
const date = z.string().datetime({ offset: true });
const terminal = z.enum(['succeeded', 'failed']);
const sync = z.object({
  id: z.string().min(1),
  status: z.string().min(1),
  startedAt: date,
  finishedAt: date.nullish(),
  error: z.string().nullish(),
  metrics: z.record(z.string(), z.unknown()).optional()
});
const output = sync.extend({ connectionId, status: terminal, finishedAt: date });
const checkpoint = selection.extend({
  region: z.enum(['us', 'eu']),
  activated: z.number().int().nonnegative(),
  seen: z
    .array(z.object({ key: z.string(), started: z.number().int().nonnegative() }))
    .max(1000)
});
const day = 24 * 60 * 60_000;
const eventKey = (event: z.output<typeof output>) =>
  `${event.connectionId}:${event.id}:${event.status}`;

export const retlSyncEvents = triggerGroup(spec, {
  key: 'retl_sync_events',
  name: 'Reverse ETL Sync Events',
  description: 'Watch completed runs for a RudderStack Reverse ETL connection.',
  selectionSchema: selection,
  eventSchema: output
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const selected = parseWithServiceError(
        selection,
        ctx.input.selection,
        'Select a Reverse ETL connection.'
      );
      const region = ctx.config.region;
      const now = Date.now();
      const saved =
        ctx.input.state == null
          ? { ...selected, region, activated: now, seen: [] }
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'Invalid RudderStack sync checkpoint.'
            );
      if (saved.region !== region || saved.connectionId !== selected.connectionId)
        throw createApiServiceError(
          'The RudderStack region or selected connection has changed.'
        );
      // The API can filter by start time only; keep rescanning a bounded range for late finishes.
      const start = now - day;
      const client = new ControlPlaneClient({ token: ctx.auth.token, region });
      const result = await client.listRetlSyncs(selected.connectionId, {
        startedAfter: new Date(start).toISOString(),
        startedBefore: new Date(now).toISOString(),
        limit: 1000
      });
      if (result.hasMore)
        throw createApiServiceError(
          'RudderStack sync history exceeds 1,000 runs in the polling window.'
        );
      const events: { payload: z.output<typeof output>; idempotencyKey: string }[] = [];
      const seen = new Map(
        saved.seen.filter(row => row.started >= start).map(row => [row.key, row.started])
      );
      for (const raw of result.syncs) {
        const run = parseWithServiceError(
          sync,
          raw,
          'Invalid RudderStack sync-history record.'
        );
        if (!terminal.safeParse(run.status).success) continue;
        const payload = parseWithServiceError(
          output,
          { ...run, ...selected },
          'Invalid RudderStack completed sync.'
        );
        const started = Date.parse(payload.startedAt);
        const finished = Date.parse(payload.finishedAt);
        if (started < start || finished <= saved.activated || finished > now) continue;
        const key = eventKey(payload);
        if (!seen.has(key)) events.push({ payload, idempotencyKey: key });
        seen.set(key, started);
      }
      if (seen.size > 1000)
        throw createApiServiceError('RudderStack sync checkpoint exceeds 1,000 runs.');
      return {
        events,
        updatedState: { ...saved, seen: [...seen].map(([key, started]) => ({ key, started })) }
      };
    }
  })
  .routingMatchers(async ctx => [{ region: ctx.config.region }])
  .build();

export const triggers = (
  [
    ['retl_sync_succeeded', 'Reverse ETL Sync Succeeded', 'succeeded'],
    ['retl_sync_failed', 'Reverse ETL Sync Failed', 'failed']
  ] as const
).map(([key, name, status]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(retlSyncEvents)
    .input(output)
    .output(output)
    .matches(payload => output.safeParse(payload).data?.status === status)
    .eventAttributes(['connectionId', 'id', 'status'])
    .map(async ({ input }) => ({
      type: `retl.sync.${status}`,
      id: eventKey(input),
      output: input
    }))
    .build()
);
