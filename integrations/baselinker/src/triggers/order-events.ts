import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { BaseLinkerClient } from '../lib/client';
import { spec } from '../spec';

const orderCreated = 1;
const orderPaid = 3;
const statusChanged = 18;
const maxPages = 30;

const id = z.coerce.number().int().nonnegative();
const logSchema = z.object({
  log_id: id.optional(),
  id: id.optional(),
  log_type: id,
  order_id: id,
  object_id: id.nullish(),
  date: id
});
const responseSchema = z.object({ logs: z.array(logSchema).nullish() });
const stateSchema = z.object({ lastLogId: id, ready: z.boolean() });

const eventSchema = z.object({
  logId: z.number(),
  logType: z.number(),
  orderId: z.number(),
  objectId: z.number().nullable(),
  occurredAt: z.string()
});

export const orderEvents = triggerGroup(spec, {
  key: 'order_events',
  name: 'Order Events',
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
              'The saved order journal checkpoint is invalid.'
            );
      const client = new BaseLinkerClient({ token: ctx.auth.token });
      const emit = state?.ready === true;
      let lastLogId = state?.lastLogId ?? 0;
      let ready = false;
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];

      for (let page = 0; page < maxPages && !ready; page++) {
        const response = parseWithServiceError(
          responseSchema,
          (await client.getJournalList({
            lastLogId: lastLogId || undefined,
            logsTypes: [orderCreated, orderPaid, statusChanged]
          })) || {},
          'BaseLinker returned an invalid order journal.'
        );
        const fresh = (response.logs ?? [])
          .map(log => ({ ...log, logId: log.log_id ?? log.id ?? 0 }))
          .filter(log => log.logId > lastLogId)
          .sort((a, b) => a.logId - b.logId);
        ready = fresh.length === 0;
        for (const log of fresh) {
          lastLogId = log.logId;
          if (!emit) continue;
          events.push({
            idempotencyKey: `baselinker:journal:${log.logId}`,
            payload: {
              logId: log.logId,
              logType: log.log_type,
              orderId: log.order_id,
              objectId: log.object_id ?? null,
              occurredAt: new Date(log.date * 1000).toISOString()
            }
          });
        }
      }

      return { events, updatedState: { lastLogId, ready: emit || ready } };
    }
  })
  .build();

export const orderTriggers = [
  {
    logType: orderCreated,
    key: 'order_created',
    name: 'Order Created',
    type: 'order.created'
  },
  { logType: orderPaid, key: 'order_paid', name: 'Order Payment', type: 'order.paid' },
  {
    logType: statusChanged,
    key: 'order_status_changed',
    name: 'Order Status Changed',
    type: 'order.status_changed'
  }
].map(({ logType, key, name, type }) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(orderEvents)
    .input(eventSchema)
    .output(
      z.object({
        orderId: z.number(),
        logId: z.number(),
        occurredAt: z.string(),
        statusId: z.number().nullable().describe('New order status ID on status changes')
      })
    )
    .eventAttributes(['orderId', 'statusId'])
    .matches(payload => eventSchema.safeParse(payload).data?.logType === logType)
    .map(async ({ input }) => ({
      type,
      id: String(input.logId),
      output: {
        orderId: input.orderId,
        logId: input.logId,
        occurredAt: input.occurredAt,
        statusId: logType === statusChanged ? input.objectId : null
      }
    }))
    .build()
);
