import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { CallPageClient } from '../lib/client';
import { spec } from '../spec';

const lookbackMs = 72 * 60 * 60 * 1000;
const pageSize = 100;
const maxPages = 50;
const finishedStatuses = ['completed', 'manager-failed', 'user-failed', 'failed', 'cancelled'];

const callSchema = z.object({
  callId: z.number(),
  phoneNumber: z.string().nullable(),
  status: z.string().nullable(),
  widgetId: z.number().nullable(),
  createdAt: z.string().nullable(),
  scheduledAt: z.string().nullable(),
  fields: z.array(z.object({ label: z.string(), value: z.string() }))
});
const eventSchema = callSchema.extend({ event: z.enum(['requested', 'finished']) });
const rowSchema = z.object({
  id: z.number(),
  data: z.record(z.string(), z.unknown()).optional()
});
const stateSchema = z.object({ calls: z.array(z.tuple([z.number(), z.boolean()])) });

const text = (value: unknown) => (typeof value === 'string' && value ? value : null);

const toCall = (id: number, data: Record<string, unknown>) => {
  const fields = z
    .object({ data: z.array(z.record(z.string(), z.unknown())) })
    .safeParse(data.call_request_fields);
  return {
    callId: id,
    phoneNumber: text(data.to),
    status: text(data.human_status) ?? text(data.status),
    widgetId:
      data.leadable_type === 'Widget' && typeof data.leadable_id === 'number'
        ? data.leadable_id
        : null,
    createdAt: text(data.created_at),
    scheduledAt: text(data.scheduled_at),
    fields: (fields.success ? fields.data.data : []).map(field => ({
      label: String(field.label || field.slug || ''),
      value: String(field.value ?? '')
    }))
  };
};

export const callEvents = triggerGroup(spec, {
  key: 'call_events',
  name: 'Call Events',
  eventSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved CallPage call checkpoint is invalid.'
            );
      const client = new CallPageClient({ token: ctx.auth.token });
      const dateFrom = String(Math.floor((Date.now() - lookbackMs) / 1000));
      const previous = new Map(state?.calls);
      const current = new Map<number, boolean>();
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];

      for (let page = 0; page < maxPages; page++) {
        const { calls } = await client.getCallHistory({
          dateFrom,
          limit: pageSize,
          offset: page * pageSize
        });
        const rows = parseWithServiceError(
          z.array(rowSchema),
          calls,
          'CallPage returned an invalid call history page.'
        );
        for (const row of rows) {
          if (current.has(row.id)) continue;
          const call = toCall(row.id, row.data ?? {});
          const wasFinished = previous.get(row.id);
          const finished =
            wasFinished === true || finishedStatuses.includes(call.status ?? '');
          current.set(row.id, finished);
          if (!state) continue;
          if (wasFinished === undefined)
            events.push({
              payload: { ...call, event: 'requested' },
              idempotencyKey: `requested:${row.id}`
            });
          if (finished && !wasFinished)
            events.push({
              payload: { ...call, event: 'finished' },
              idempotencyKey: `finished:${row.id}`
            });
        }
        if (rows.length < pageSize) {
          return { events, updatedState: { calls: [...current] } };
        }
      }
      ctx.warn('callpage_call_history_page_limit');
      return { events, updatedState: { calls: [...new Map([...previous, ...current])] } };
    }
  })
  .build();

export const callTriggers = [
  { event: 'requested' as const, key: 'call_requested', name: 'Callback Requested' },
  { event: 'finished' as const, key: 'call_finished', name: 'Call Finished' }
].map(({ event, key, name }) =>
  SlateTrigger.create(spec, {
    key,
    name,
    description:
      event === 'requested'
        ? 'A visitor requested or scheduled a callback.'
        : 'A callback reached a final status: completed, failed, missed or cancelled.'
  })
    .triggerGroup(callEvents)
    .input(eventSchema)
    .output(callSchema)
    .eventAttributes(['callId', 'status'])
    .matches(payload => eventSchema.safeParse(payload).data?.event === event)
    .map(async ({ input: { event: kind, ...output } }) => ({
      type: `call.${kind}`,
      id: `${kind}:${output.callId}`,
      output
    }))
    .build()
);
