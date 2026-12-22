import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { TelTelClient } from '../lib/client';
import { spec } from '../spec';

const limit = 5000;

const smsSchema = z.object({
  smsId: z.number(),
  from: z.string().nullable(),
  to: z.string().nullable(),
  message: z.string().nullable(),
  receivedAt: z.string().nullable()
});
const rowSchema = z.object({
  id: z.number(),
  from: z.string().nullish(),
  to: z.string().nullish(),
  message: z.string().nullish(),
  received_at: z.string().nullish()
});
const responseSchema = z.object({ data: z.array(z.unknown()) });
const stateSchema = z.object({ lastId: z.number() });

export const smsEvents = triggerGroup(spec, {
  key: 'sms_events',
  name: 'SMS Events',
  eventSchema: smsSchema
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
              'The saved TelTel SMS checkpoint is invalid.'
            );
      const { data } = parseWithServiceError(
        responseSchema,
        await new TelTelClient(ctx.auth.token).listSms({ direction: 'inbound', limit }),
        'TelTel returned an invalid inbound SMS response.'
      );
      const rows = data.flatMap(value => {
        const row = rowSchema.safeParse(value);
        if (!row.success) ctx.warn('teltel_sms_skipped');
        return row.success ? [row.data] : [];
      });
      const lastId = rows.reduce((max, row) => Math.max(max, row.id), state?.lastId ?? 0);
      const fresh = state ? rows.filter(row => row.id > state.lastId) : [];
      // The list only pages 100 rows deep, so one request is the whole window.
      if (fresh.length === limit) ctx.warn('teltel_sms_window_truncated');

      return {
        events: fresh
          .sort((a, b) => a.id - b.id)
          .map(row => ({
            idempotencyKey: `sms:${row.id}`,
            payload: {
              smsId: row.id,
              from: row.from ?? null,
              to: row.to ?? null,
              message: row.message ?? null,
              receivedAt: row.received_at ?? null
            }
          })),
        updatedState: { lastId }
      };
    }
  })
  .build();

export const smsReceived = SlateTrigger.create(spec, {
  key: 'sms_received',
  name: 'SMS Received',
  description: 'An inbound SMS arrived on one of your numbers.'
})
  .triggerGroup(smsEvents)
  .input(smsSchema)
  .output(smsSchema)
  .eventAttributes(['smsId', 'from', 'to'])
  .matches(payload => smsSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'sms.received',
    id: `sms:${input.smsId}`,
    output: input
  }))
  .build();
