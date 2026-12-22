import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { customerSchema, paymentSchema } from '../lib/schemas';
import { spec } from '../spec';

const payment = paymentSchema.pick({
  paymentId: true,
  customerId: true,
  formId: true,
  date: true,
  status: true,
  amount: true,
  currency: true,
  customId: true,
  customFields: true
});
const plan = customerSchema
  .pick({ customerId: true, formId: true, customId: true, customFields: true })
  .extend({ subscriptionId: z.number(), checkoutDate: z.string(), status: z.string() });
const paymentEvent = z.object({ type: z.literal('payment.created'), data: payment });
const planEvent = z.object({ type: z.literal('plan.created'), data: plan });
const overlap = 60 * 60 * 1_000;
const day = 24 * overlap;
const pageSize = 100;
const pageBudget = 25;
const timestampSchema = z.number().int().nonnegative().max(8_640_000_000_000_000);
const windowSchema = z.object({
  from: timestampSchema,
  through: timestampSchema,
  offset: z.number().int().nonnegative().multipleOf(pageSize)
});
const stateSchema = z.object({
  baseline: timestampSchema,
  checkedThrough: timestampSchema,
  window: windowSchema.nullable(),
  seen: z.array(seenEntrySchema)
});
const dayStart = (time: number) => Math.floor(time / day) * day;
const dateOnly = (time: number) => new Date(time).toISOString().slice(0, 10);
const paymentId = (id: number) => `payment:${id}`;
const planId = (id: number) => `plan:${id}`;

const scanStart = (baseline: number, checkedThrough: number) =>
  Math.max(baseline, checkedThrough - overlap);

const pollFeed =
  <Row, Event>(
    readPage: (
      client: Client,
      page: { count: number; offset: number; dateFrom: string; dateTo: string }
    ) => Promise<Row[]>,
    toEvent: (row: Row) => { payload: Event; idempotencyKey: string; timestamp: string } | null
  ) =>
  async (ctx: { auth: { token: string }; input: { state: unknown } }) => {
    let now = Date.now();
    if (ctx.input.state === null) {
      return {
        events: [],
        updatedState: { baseline: now, checkedThrough: now, window: null, seen: [] }
      };
    }

    let {
      baseline,
      checkedThrough,
      window,
      seen: savedSeen
    } = parseWithServiceError(
      stateSchema,
      ctx.input.state,
      'Invalid MoonClerk polling state.'
    );
    if (
      checkedThrough < baseline ||
      (window &&
        (window.from !== scanStart(baseline, checkedThrough) ||
          window.through <= checkedThrough ||
          window.through > dayStart(checkedThrough) + day))
    ) {
      throw createApiServiceError('The MoonClerk billing checkpoint is out of order.');
    }
    if (now < (window?.through ?? checkedThrough)) return { events: [] };

    let client = new Client(ctx.auth);
    let seen = new Map(savedSeen.map(entry => [entry.key, entry.at]));
    let events: { payload: Event; idempotencyKey: string; at: number }[] = [];
    for (let page = 0; page < pageBudget; page++) {
      if (!window) {
        if (checkedThrough >= now) break;
        // The API only accepts whole UTC dates. Keep the exact timestamp bounds fixed when a
        // scan has to continue at a later offset.
        window = {
          from: scanStart(baseline, checkedThrough),
          through: Math.min(now, dayStart(checkedThrough) + day),
          offset: 0
        };
      }
      let rows = await readPage(client, {
        count: pageSize,
        offset: window.offset,
        dateFrom: dateOnly(window.from),
        dateTo: dateOnly(window.through - 1)
      });
      if (rows.length > pageSize)
        throw createApiServiceError('MoonClerk returned more rows than requested.');
      for (let row of rows) {
        let event = toEvent(row);
        if (!event) continue;
        let { payload, idempotencyKey, timestamp } = event;
        let at = Date.parse(timestamp);
        if (!Number.isFinite(at))
          throw createApiServiceError('MoonClerk returned an invalid billing timestamp.');
        if (
          at <= baseline ||
          at < window.from ||
          at >= window.through ||
          seen.has(idempotencyKey)
        )
          continue;
        seen.set(idempotencyKey, at);
        events.push({ payload, idempotencyKey, at });
      }
      if (rows.length < pageSize) {
        checkedThrough = window.through;
        window = null;
      } else {
        window.offset += rows.length;
      }
    }
    let keepFrom = window?.from ?? scanStart(baseline, checkedThrough);
    return {
      events: events
        .sort((a, b) => a.at - b.at || a.idempotencyKey.localeCompare(b.idempotencyKey))
        .map(({ payload, idempotencyKey }) => ({ payload, idempotencyKey })),
      updatedState: {
        baseline,
        checkedThrough,
        window,
        seen: [...seen].filter(([, at]) => at >= keepFrom).map(([key, at]) => ({ key, at }))
      }
    };
  };

export let payments = triggerGroup(spec, {
  key: 'payments',
  name: 'Payments',
  description: 'Watch MoonClerk for new payment records.',
  eventSchema: paymentEvent
})
  .polling({
    intervalSeconds: 900,
    pollEvents: pollFeed(
      (client, page) => client.listPayments(page),
      row => ({
        payload: {
          type: 'payment.created',
          data: parseWithServiceError(payment, row, 'Invalid MoonClerk payment data.')
        } satisfies z.infer<typeof paymentEvent>,
        idempotencyKey: paymentId(row.paymentId),
        timestamp: row.date
      })
    )
  })
  .routingMatchers(async () => []) // Polls use only the current account's API key.
  .build();

export let plans = triggerGroup(spec, {
  key: 'plans',
  name: 'Plans',
  description: 'Watch MoonClerk for new recurring plan checkouts.',
  eventSchema: planEvent
})
  .polling({
    intervalSeconds: 900,
    pollEvents: pollFeed(
      (client, { count, offset, dateFrom, dateTo }) =>
        client.listCustomers({ count, offset, checkoutFrom: dateFrom, checkoutTo: dateTo }),
      row => {
        if (!row.subscription || !row.checkout) return null;
        let checkoutDate = row.checkout.date;
        if (typeof checkoutDate !== 'string')
          throw createApiServiceError('MoonClerk returned an invalid plan checkout date.');
        return {
          payload: {
            type: 'plan.created',
            data: parseWithServiceError(
              plan,
              {
                ...row,
                subscriptionId: row.subscription.subscriptionId,
                checkoutDate,
                status: row.subscription.status
              },
              'Invalid MoonClerk recurring plan data.'
            )
          } satisfies z.infer<typeof planEvent>,
          idempotencyKey: planId(row.customerId),
          timestamp: checkoutDate
        };
      }
    )
  })
  .routingMatchers(async () => []) // Polls use only the current account's API key.
  .build();

export let paymentCreated = SlateTrigger.create(spec, {
  key: 'payment_created',
  name: 'Payment Created',
  description: 'Runs when a new MoonClerk payment record is observed, regardless of status.'
})
  .triggerGroup(payments)
  .input(paymentEvent)
  .output(payment)
  .eventAttributes(['paymentId', 'formId', 'customerId', 'status'])
  .matches(value => paymentEvent.safeParse(value).success)
  .map(async ({ input }) => ({
    type: input.type,
    id: paymentId(input.data.paymentId),
    output: input.data
  }))
  .build();

export let planCreated = SlateTrigger.create(spec, {
  key: 'plan_created',
  name: 'Plan Created',
  description: 'Runs when a new recurring plan checkout is observed in MoonClerk.'
})
  .triggerGroup(plans)
  .input(planEvent)
  .output(plan)
  .eventAttributes(['customerId', 'formId', 'subscriptionId', 'status'])
  .matches(value => planEvent.safeParse(value).success)
  .map(async ({ input }) => ({
    type: input.type,
    id: planId(input.data.customerId),
    output: input.data
  }))
  .build();
