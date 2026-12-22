import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const orderId = z.number().int().positive();
const accountId = z.union([z.number().int().positive(), z.string().regex(/^[1-9]\d*$/)]);
const orderLimit = 100;
const recoveryLimit = 500;
const orderSchema = z.object({
  id: orderId,
  title: z.string().nullish(),
  status: z.string().nullish()
});
const outputSchema = orderSchema.extend({ accountId: z.string().regex(/^[1-9]\d*$/) });
const stateSchema = z.object({
  accountId: outputSchema.shape.accountId,
  orderIds: z.array(orderId).max(orderLimit)
});
const connectedAccount = async (client: Client) =>
  String(
    parseWithServiceError(
      z.object({ id: accountId }),
      await client.getTriggerAccount(),
      'Acuity did not return the connected account ID.'
    ).id
  );
const identity = (row: z.infer<typeof outputSchema>) => `${row.accountId}:${row.id}`;
const readOrders = async (client: Client, limit: number) => {
  let orders = parseWithServiceError(
    z.array(orderSchema).max(limit),
    await client.listTriggerOrders(limit),
    'Acuity returned an invalid store order list.'
  );
  if (new Set(orders.map(row => row.id)).size !== orders.length)
    throw createApiServiceError('Acuity returned duplicate order IDs.');
  return orders;
};

export let storeOrders = triggerGroup(spec, {
  key: 'store_orders',
  name: 'Store Orders',
  description:
    'Watch new orders appearing in the Acuity online store, regardless of payment status.',
  eventSchema: outputSchema
})
  .routingMatchers(async ctx => [{ accountId: await connectedAccount(new Client(ctx.auth)) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved Acuity order checkpoint is invalid.'
            );
      let client = new Client(ctx.auth);
      let accountId = await connectedAccount(client);
      if (state && state.accountId !== accountId)
        throw createApiServiceError(
          'The Acuity connection does not match the saved order checkpoint.'
        );
      let orders = await readOrders(client, orderLimit);
      if (!state)
        return {
          events: [],
          updatedState: { accountId, orderIds: orders.map(row => row.id) }
        };
      if (!orders.length) return { events: [] };
      let prior = new Set(state.orderIds);
      let boundary = orders.findIndex(row => prior.has(row.id));
      let completeFromEmpty = prior.size === 0 && orders.length < orderLimit;
      if (boundary < 0 && orders.length === orderLimit) {
        // Acuity documents a max parameter but no cursor. Widen once and use
        // the wider snapshot alone; the first result may have shifted.
        orders = await readOrders(client, recoveryLimit);
        boundary = orders.findIndex(row => prior.has(row.id));
        // Exactly 100 could mean that the provider clamped the larger request.
        completeFromEmpty =
          prior.size === 0 && orders.length !== orderLimit && orders.length < recoveryLimit;
      }
      if (boundary < 0 && !completeFromEmpty)
        throw createApiServiceError(
          'Acuity no longer returns an overlapping order history window within the recovery limit.'
        );
      let events = orders
        .slice(0, boundary < 0 ? orders.length : boundary)
        .reverse()
        .map(row => {
          let payload = { ...row, accountId };
          return { payload, idempotencyKey: identity(payload) };
        });
      return {
        events,
        updatedState: { accountId, orderIds: orders.slice(0, orderLimit).map(row => row.id) }
      };
    }
  })
  .build();

export let storeOrderCreated = SlateTrigger.create(spec, {
  key: 'store_order_created',
  name: 'Store Order Created'
})
  .triggerGroup(storeOrders)
  .input(outputSchema)
  .output(outputSchema)
  .eventAttributes(['id', 'status'])
  .matches(payload => outputSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'store_order.created',
    id: identity(input),
    output: input
  }))
  .build();
