import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const overlapMs = 60 * 60 * 1000;

const replySchema = z.object({
  replyId: z.string(),
  phoneNumber: z.string().nullable(),
  message: z.string().nullable(),
  kind: z.string().nullable(),
  campaignId: z.string().nullable(),
  sendId: z.string().nullable(),
  receivedAt: z.string()
});
const rowSchema = z.object({
  _id: z.string().min(1),
  Msisdn: z.union([z.string(), z.number()]).nullish(),
  Message: z.string().nullish(),
  kind: z.string().nullish(),
  campaign_id: z.string().nullish(),
  UserReference: z.string().nullish(),
  Received: z.string()
});
const responseSchema = z.object({ data: z.array(z.unknown()) });
const stateSchema = z.object({
  through: z.number(),
  seen: z.array(z.tuple([z.string(), z.number()]))
});

export const replyEvents = triggerGroup(spec, {
  key: 'reply_events',
  name: 'Reply Events',
  eventSchema: replySchema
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
              'The saved Dripcel reply checkpoint is invalid.'
            );
      const through = Date.now();
      const from = (state?.through ?? through) - overlapMs;
      const response = parseWithServiceError(
        responseSchema,
        await new Client(ctx.auth).searchReplies({
          received: { $gte: new Date(from).toISOString() }
        }),
        'Dripcel returned an invalid replies response.'
      );
      const seen = new Map(state?.seen);
      const events: { payload: z.infer<typeof replySchema>; idempotencyKey: string }[] = [];

      for (const item of response.data) {
        const row = rowSchema.safeParse(item);
        const at = row.success ? Date.parse(row.data.Received) : Number.NaN;
        if (!row.success || !Number.isFinite(at)) {
          ctx.warn('dripcel_reply_invalid');
          continue;
        }
        const reply = row.data;
        if (seen.has(reply._id)) continue;
        seen.set(reply._id, at);
        if (!state) continue;
        events.push({
          idempotencyKey: reply._id,
          payload: {
            replyId: reply._id,
            phoneNumber: reply.Msisdn == null ? null : String(reply.Msisdn),
            message: reply.Message ?? null,
            kind: reply.kind ?? null,
            campaignId: reply.campaign_id ?? null,
            sendId: reply.UserReference ?? null,
            receivedAt: reply.Received
          }
        });
      }

      return {
        events,
        updatedState: {
          through,
          seen: [...seen].filter(([, at]) => at >= through - overlapMs)
        }
      };
    }
  })
  .build();

export const replyReceived = SlateTrigger.create(spec, {
  key: 'reply_received',
  name: 'Reply Received',
  description: 'A contact replied to an SMS, including opt-in and opt-out replies.'
})
  .triggerGroup(replyEvents)
  .input(replySchema)
  .output(replySchema)
  .eventAttributes(['replyId', 'kind', 'campaignId'])
  .matches(payload => replySchema.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'reply.received', id: input.replyId, output: input }))
  .build();
