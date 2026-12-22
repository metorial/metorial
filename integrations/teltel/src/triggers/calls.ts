import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { TelTelClient } from '../lib/client';
import { spec } from '../spec';

// Calls are filtered by start time but listed only once they have ended.
const lookbackMs = 6 * 60 * 60 * 1000;
const pageSize = 1000;
const maxPages = 20;
const timezone = 'GMT+00:00';

const party = z.object({ number: z.string().nullable(), userId: z.number().nullable() });
const callSchema = z.object({
  callId: z.string(),
  direction: z.string().nullable(),
  status: z.string().nullable(),
  type: z.string().nullable(),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
  durationSeconds: z.number().nullable(),
  caller: party,
  callee: party,
  recordingUrl: z.string().nullable()
});
const rowParty = z
  .object({ number: z.string().nullish(), user_id: z.number().nullish() })
  .nullish();
const rowSchema = z.object({
  call_id: z.string().min(1),
  starttime: z.string(),
  stoptime: z.string().nullish(),
  direction: z.string().nullish(),
  status: z.string().nullish(),
  type: z.string().nullish(),
  duration_sec: z.number().nullish(),
  caller: rowParty,
  callee: rowParty,
  audio_url: z.string().nullish()
});
const responseSchema = z.object({ data: z.array(z.unknown()) });
const stateSchema = z.object({
  through: z.number(),
  seen: z.array(z.tuple([z.string(), z.number()]))
});

const parseUtc = (value: string) => Date.parse(`${value.replace(' ', 'T').slice(0, 19)}Z`);
const toUtc = (value: string | null | undefined) => {
  const at = value ? parseUtc(value) : Number.NaN;
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
};

const toParty = (value: z.infer<typeof rowParty>) => ({
  number: value?.number ?? null,
  userId: value?.user_id ?? null
});

export const callEvents = triggerGroup(spec, {
  key: 'call_events',
  name: 'Call Events',
  eventSchema: callSchema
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
              'The saved TelTel call checkpoint is invalid.'
            );
      const client = new TelTelClient(ctx.auth.token);
      const through = Date.now();
      const from = (state?.through ?? through) - lookbackMs;
      const seen = new Map(state?.seen);
      const events: { payload: z.infer<typeof callSchema>; idempotencyKey: string }[] = [];

      const done = () => ({
        events,
        updatedState: {
          through,
          seen: [...seen].filter(([, at]) => at >= through - lookbackMs)
        }
      });

      for (let page = 0; page < maxPages; page++) {
        const { data } = parseWithServiceError(
          responseSchema,
          await client.listCalls({
            dateFrom: new Date(from).toISOString().slice(0, 19),
            limit: pageSize,
            offset: page * pageSize,
            timezone
          }),
          'TelTel returned an invalid calls response.'
        );
        for (const item of data) {
          const row = rowSchema.safeParse(item);
          const at = row.success ? parseUtc(row.data.starttime) : Number.NaN;
          if (!row.success || !Number.isFinite(at)) {
            ctx.warn('teltel_call_invalid');
            continue;
          }
          const call = row.data;
          if (seen.has(call.call_id)) continue;
          seen.set(call.call_id, at);
          if (!state) continue;
          events.push({
            idempotencyKey: `call:${call.call_id}`,
            payload: {
              callId: call.call_id,
              direction: call.direction ?? null,
              status: call.status ?? null,
              type: call.type ?? null,
              startedAt: new Date(at).toISOString(),
              endedAt: toUtc(call.stoptime),
              durationSeconds: call.duration_sec ?? null,
              caller: toParty(call.caller),
              callee: toParty(call.callee),
              recordingUrl: call.audio_url ?? null
            }
          });
        }
        if (data.length < pageSize) return done();
      }
      // Newest first, so only the oldest calls of the window are left out.
      ctx.warn('teltel_call_window_truncated');
      return done();
    }
  })
  .build();

export const callCompleted = SlateTrigger.create(spec, {
  key: 'call_completed',
  name: 'Call Completed',
  description: 'A call ended and appeared in your call history, answered or not.'
})
  .triggerGroup(callEvents)
  .input(callSchema)
  .output(callSchema)
  .eventAttributes(['callId', 'direction', 'status'])
  .matches(payload => callSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'call.completed',
    id: `call:${input.callId}`,
    output: input
  }))
  .build();
