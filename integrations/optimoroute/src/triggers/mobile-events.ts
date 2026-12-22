import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const eventSchema = z.object({
  eventKey: z.string(),
  status: z.enum(['success', 'failed', 'rejected']),
  occurredAt: z.string(),
  orderNo: z.string().optional(),
  orderId: z.string().optional(),
  driverName: z.string().optional(),
  driverSerial: z.string().optional(),
  driverExternalId: z.string().optional()
});
const text = z.string().nullish().catch(undefined);
const row = z.looseObject({
  event: z.enum(['success', 'failed', 'rejected']),
  unixTimestamp: z.number().positive(),
  orderNo: text,
  orderId: text,
  id: text,
  driverName: text,
  driverSerial: text,
  driverExternalId: text
});
const pageSchema = z.object({
  events: z.array(z.unknown()).nullish(),
  tag: z.string().nullish(),
  remainingEvents: z.number().nullish()
});
const stateSchema = z.object({
  connection: z.string(),
  tag: z.string(),
  ready: z.boolean()
});
const pages = 20;

export const mobileEvents = triggerGroup(spec, {
  key: 'mobile_events',
  name: 'Driver App Events',
  description: 'Order outcomes reported from the driver app for live routes.',
  eventSchema
})
  .routingMatchers(async ({ auth }) => [{ connection: seenEntryKey(auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const connection = seenEntryKey(ctx.auth.token);
      const prior = ctx.input.state
        ? parseWithServiceError(
            stateSchema,
            ctx.input.state,
            'Invalid OptimoRoute event checkpoint.'
          )
        : null;
      const state = prior?.connection === connection ? prior : null;
      const client = new Client({ token: ctx.auth.token });
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let tag = state?.tag ?? '';
      let drained = false;

      for (let page = 0; page < pages && !drained; page++) {
        const result = parseWithServiceError(
          pageSchema,
          await client.getEvents(tag),
          'OptimoRoute returned an invalid event list.'
        );
        drained = !result.remainingEvents;
        if (!drained && (!result.tag || result.tag === tag))
          throw createApiServiceError('OptimoRoute did not advance the event tag.');
        tag = result.tag || tag;
        // Until the first full read, everything is history.
        if (!state?.ready) continue;
        for (const value of result.events ?? []) {
          const parsed = row.safeParse(value);
          if (!parsed.success) continue;
          const { data } = parsed;
          const eventKey = seenEntryKey(
            JSON.stringify([
              data.event,
              data.unixTimestamp,
              data.orderId ?? data.id,
              data.orderNo,
              data.driverSerial
            ])
          );
          events.push({
            idempotencyKey: eventKey,
            payload: {
              eventKey,
              status: data.event,
              occurredAt: new Date(data.unixTimestamp * 1000).toISOString(),
              orderNo: data.orderNo ?? undefined,
              orderId: data.orderId ?? data.id ?? undefined,
              driverName: data.driverName ?? undefined,
              driverSerial: data.driverSerial ?? undefined,
              driverExternalId: data.driverExternalId ?? undefined
            }
          });
        }
      }
      return {
        events,
        updatedState: { connection, tag, ready: Boolean(state?.ready) || drained }
      };
    }
  })
  .build();

export const orderCompleted = SlateTrigger.create(spec, {
  key: 'order_completed',
  name: 'Order Completed',
  description: 'A driver completed an order successfully.'
})
  .triggerGroup(mobileEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['orderNo', 'orderId', 'driverSerial'])
  .matches(value => eventSchema.safeParse(value).data?.status === 'success')
  .map(async ({ input }) => ({ type: 'order.completed', id: input.eventKey, output: input }))
  .build();

export const orderFailed = SlateTrigger.create(spec, {
  key: 'order_failed',
  name: 'Order Failed',
  description: 'A driver failed to complete an order or rejected it.'
})
  .triggerGroup(mobileEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['status', 'orderNo', 'orderId', 'driverSerial'])
  .matches(value => {
    const status = eventSchema.safeParse(value).data?.status;
    return status === 'failed' || status === 'rejected';
  })
  .map(async ({ input }) => ({
    type: `order.${input.status}`,
    id: input.eventKey,
    output: input
  }))
  .build();
