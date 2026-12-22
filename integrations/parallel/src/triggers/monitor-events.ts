import { createHash } from 'node:crypto';
import {
  assertNewPageToken,
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { monitorIdSchema as monitorId } from '../lib/schemas';
import { spec } from '../spec';

const maxPages = 10;
const identifier = z.string().min(1).max(256);
const cursorSchema = z.string().min(1).max(4096);
const timestamp = z.iso.datetime({ offset: true });
const selectionSchema = z.object({
  monitorId: monitorId.describe('The Parallel monitor to watch.')
});
const checkpoint = z.object({
  monitorId,
  head: z.string().min(1).max(2048).nullable()
});
const monitorPage = z.object({
  monitors: z
    .array(
      z.object({
        monitor_id: monitorId,
        settings: z.object({ query: z.string().optional() }).optional()
      })
    )
    .max(100),
  next_cursor: cursorSchema.nullish()
});
const detection = {
  event_id: identifier.nullable(),
  event_group_id: identifier,
  event_date: z.string().nullable()
};
const taskOutput = z.looseObject({ type: z.enum(['text', 'json']) });
const upstreamEvent = z.discriminatedUnion('event_type', [
  z.looseObject({ event_type: z.literal('event_stream'), ...detection, output: taskOutput }),
  z.looseObject({
    event_type: z.literal('snapshot'),
    ...detection,
    changed_output: taskOutput,
    previous_output: taskOutput
  }),
  z.looseObject({ event_type: z.literal('completion'), timestamp }),
  z.looseObject({ event_type: z.literal('error'), timestamp, error_message: z.string() })
]);
const eventPage = z.object({
  events: z.array(upstreamEvent).max(100),
  next_cursor: cursorSchema.nullish()
});
const eventType = z.enum([
  'monitor.event.detected',
  'monitor.execution.completed',
  'monitor.execution.failed'
]);
const eventSchema = z.object({
  type: eventType,
  id: z.string(),
  monitorId,
  eventKind: z.enum(['event_stream', 'snapshot', 'completion', 'error']),
  eventGroupId: identifier.nullable(),
  occurredAt: z.string().nullable(),
  event: upstreamEvent
});

const monitorEventKey = (row: z.infer<typeof upstreamEvent>) =>
  JSON.stringify(
    row.event_type === 'event_stream' || row.event_type === 'snapshot'
      ? [
          'detection',
          row.event_id ?? createHash('sha256').update(JSON.stringify(row)).digest('base64url')
        ]
      : [row.event_type, row.timestamp]
  );

const outcome: Record<
  z.infer<typeof upstreamEvent>['event_type'],
  z.infer<typeof eventType>
> = {
  event_stream: 'monitor.event.detected',
  snapshot: 'monitor.event.detected',
  completion: 'monitor.execution.completed',
  error: 'monitor.execution.failed'
};

const cursorError = () =>
  createApiServiceError('Parallel repeated a monitor pagination cursor.');

export const monitorEvents = triggerGroup(spec, {
  key: 'monitor_events',
  name: 'Monitor Events',
  selectionSchema,
  eventSchema
})
  .selectionOptions({
    monitorId: {
      list: async ({ auth, input }) => {
        const cursor =
          parseWithServiceError(
            cursorSchema.nullish(),
            input.pageToken,
            'Invalid Parallel monitor picker cursor.'
          ) ?? undefined;
        const page = parseWithServiceError(
          monitorPage,
          await new Client(auth.token).listMonitorTriggerOptions(cursor),
          'Parallel returned an invalid monitor picker page.'
        );
        if (cursor && cursor === page.next_cursor) throw cursorError();
        const query = input.query?.trim().toLowerCase();
        return {
          options: page.monitors
            .filter(
              row =>
                !query ||
                `${row.monitor_id} ${row.settings?.query ?? ''}`.toLowerCase().includes(query)
            )
            .map(row => ({
              value: row.monitor_id,
              label: row.settings?.query || row.monitor_id
            })),
          nextPageToken: page.next_cursor ?? null
        };
      }
    }
  })
  .routingMatchers(async ({ auth }) => [
    { credentialScope: createHash('sha256').update(auth.token).digest('base64url') }
  ])
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      const { auth, input } = ctx;
      const { monitorId } = parseWithServiceError(
        selectionSchema,
        input.selection,
        'Select an accessible Parallel monitor.'
      );
      const saved = parseWithServiceError(
        checkpoint.nullish(),
        input.state,
        'The saved Parallel monitor checkpoint is invalid.'
      );
      if (saved && saved.monitorId !== monitorId) {
        throw createApiServiceError(
          'The saved checkpoint belongs to a different Parallel monitor.'
        );
      }
      const client = new Client(auth.token);
      const cursors = new Set<string>();
      const seen = new Set<string>();
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let head: string | null = null;
      let cursor: string | undefined;

      for (let index = 0; index < maxPages; index++) {
        const page = parseWithServiceError(
          eventPage,
          await client.listMonitorTriggerEvents(monitorId, cursor),
          'Parallel returned an invalid monitor event page.'
        );
        for (const row of page.events) {
          const key = monitorEventKey(row);
          head ??= key;
          if (!saved || key === saved.head) {
            return { events: events.reverse(), updatedState: { monitorId, head } };
          }
          if (seen.has(key)) continue;
          seen.add(key);
          const id = JSON.stringify([monitorId, key]);
          const isDetection =
            row.event_type === 'event_stream' || row.event_type === 'snapshot';
          events.push({
            idempotencyKey: id,
            payload: {
              type: outcome[row.event_type],
              id,
              monitorId,
              eventKind: row.event_type,
              eventGroupId: isDetection ? row.event_group_id : null,
              occurredAt: isDetection ? row.event_date : row.timestamp,
              event: row
            }
          });
        }
        cursor = page.next_cursor ?? undefined;
        if (!cursor) {
          // Everything still listed is newer than an event that has left the history.
          if (saved?.head) {
            ctx.warn({
              message: 'The last Parallel monitor event is no longer in its retained history.',
              reason: 'parallel_monitor_checkpoint_expired'
            });
          }
          return { events: events.reverse(), updatedState: { monitorId, head } };
        }
        assertNewPageToken(cursors, cursor, cursorError);
      }
      throw createApiServiceError(
        'The Parallel monitor scan exceeded ten pages before reaching its last checkpoint.'
      );
    }
  })
  .build();

const trigger = (key: string, name: string, type: z.infer<typeof eventType>) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(monitorEvents)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['monitorId', 'eventKind', 'eventGroupId'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return (
        event.success &&
        event.data.type === type &&
        outcome[event.data.eventKind] === type &&
        event.data.eventKind === event.data.event.event_type
      );
    })
    .map(async ({ input }) => ({ type: input.type, id: input.id, output: input }))
    .build();

export const monitorEventDetected = trigger(
  'monitor_event_detected',
  'Monitor Change Detected',
  'monitor.event.detected'
);
export const monitorExecutionCompleted = trigger(
  'monitor_execution_completed',
  'Monitor Execution Completed',
  'monitor.execution.completed'
);
export const monitorExecutionFailed = trigger(
  'monitor_execution_failed',
  'Monitor Execution Failed',
  'monitor.execution.failed'
);
