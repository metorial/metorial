import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { ContextClient } from '../lib/client';
import { spec } from '../spec';

const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const millis = z.number().int().min(0).max(8_640_000_000_000_000);
const cursor = z.string().min(1).max(4096);
const changeSchema = z.object({
  id,
  monitor_id: id,
  run_id: id,
  target_type: z.enum(['page', 'sitemap', 'extract', 'search']),
  change_detection_type: z.enum(['exact', 'semantic']),
  detected_at: z.iso.datetime({ offset: true })
});
const pageSchema = z.object({
  data: z.array(changeSchema).max(25),
  has_more: z.boolean(),
  next_cursor: cursor.nullable()
});
const stateSchema = z.object({
  connection: z.string().regex(/^[a-f0-9]{64}$/),
  since: millis,
  window: z.object({ until: millis, cursor }).nullable()
});
const outputSchema = z.object({
  changeId: id,
  monitorId: id,
  runId: id,
  targetType: changeSchema.shape.target_type,
  detectionType: changeSchema.shape.change_detection_type,
  detectedAt: changeSchema.shape.detected_at
});
const eventSchema = outputSchema.extend({ type: z.literal('change.detected') });
const connectionId = (token: string) => createHash('sha256').update(token).digest('hex');
const changeId = (event: z.infer<typeof outputSchema>) =>
  `${event.monitorId}/${event.changeId}`;

export const monitorChanges = triggerGroup(spec, {
  key: 'monitor_changes',
  name: 'Monitor Changes',
  description: 'Check for recorded changes across monitors visible to the connected API key.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const connection = connectionId(ctx.auth.token);
      const now = Date.now();
      const state =
        ctx.input.state === null
          ? { connection, since: now, window: null }
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid saved monitor checkpoint.'
            );
      if (state.connection !== connection || ctx.input.state === null) {
        return { events: [], updatedState: { connection, since: now, window: null } };
      }

      // The documented change feed is read-only and does not replace a monitor's one webhook.
      // https://docs.context.dev/api-reference/monitors/account-changes
      const until = state.window?.until ?? now - 60_000;
      if (until <= state.since) return { events: [] };
      if (until > now) throw createApiServiceError('Invalid monitor polling window.');
      const client = new ContextClient(ctx.auth.token);
      let next = state.window?.cursor ?? null;
      const cursors = new Set(next === null ? [] : [next]);
      const events = new Map<
        string,
        { payload: z.infer<typeof eventSchema>; idempotencyKey: string }
      >();

      for (let pageNumber = 0; pageNumber < 3; pageNumber++) {
        const page = parseWithServiceError(
          pageSchema,
          await client.request('list account monitor changes', {
            method: 'GET',
            path: '/monitors/changes',
            query: {
              since: new Date(state.since).toISOString(),
              until: new Date(until).toISOString(),
              limit: 25,
              cursor: next ?? undefined
            },
            timeoutMs: 10_000
          }),
          'Context.dev returned an invalid monitor changes page.'
        );
        for (const change of page.data) {
          const at = Date.parse(change.detected_at);
          if (at < state.since || at > until)
            throw createApiServiceError(
              'Context.dev returned a change outside the requested window.'
            );
          if (at === until) continue;
          const payload = {
            type: 'change.detected' as const,
            changeId: change.id,
            monitorId: change.monitor_id,
            runId: change.run_id,
            targetType: change.target_type,
            detectionType: change.change_detection_type,
            detectedAt: change.detected_at
          };
          const idempotencyKey = changeId(payload);
          events.set(idempotencyKey, { payload, idempotencyKey });
        }
        next = page.next_cursor;
        if (page.has_more !== (next !== null) || (next !== null && cursors.has(next)))
          throw createApiServiceError(
            'Context.dev returned an invalid monitor changes cursor.'
          );
        if (next === null) break;
        cursors.add(next);
      }

      return {
        events: Array.from(events.values()),
        updatedState:
          next === null
            ? { connection, since: until, window: null }
            : { ...state, window: { until, cursor: next } }
      };
    }
  })
  .routingMatchers(async ctx => [{ connection: connectionId(ctx.auth.token) }])
  .build();

export const monitorChangeDetected = SlateTrigger.create(spec, {
  key: 'monitor_change_detected',
  name: 'Monitor Change Detected',
  description: 'Fires when a monitor records a change, with IDs for retrieving its details.'
})
  .triggerGroup(monitorChanges)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['monitorId', 'targetType'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { type, ...output } }) => ({ type, id: changeId(output), output }))
  .build();
