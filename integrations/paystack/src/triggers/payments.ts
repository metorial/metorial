import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { PaystackClient } from '../lib/client';
import { exactId, pagination, records } from '../lib/transport';
import { spec } from '../spec';

const day = 86_400_000;
const pageLimit = 20;
const pageSize = 50;
const output = z.object({
  transactionId: z.string().regex(/^[1-9]\d*$/),
  reference: z.string().min(1),
  status: z.literal('success'),
  mode: z.enum(['test', 'live']),
  amount: z.number().int().nonnegative(),
  currency: z.string().min(1),
  paidAt: z.iso.datetime({ offset: true })
});
const stamp = z
  .number()
  .int()
  .nonnegative()
  .max(8_640_000_000_000_000 - day);
const checkpoint = z.object({
  start: stamp,
  pending: z.object({ end: stamp, cursor: z.string().min(1).max(2048) }).optional()
});
const fingerprint = (token: string) => createHash('sha256').update(token).digest('hex');
const fail = (message: string) =>
  createApiServiceError(message, { reason: 'paystack_payment_poll' });
const eventKey = (event: z.infer<typeof output>) => `${event.mode}:${event.transactionId}`;

export const payments = triggerGroup(spec, {
  key: 'payments',
  name: 'Payments',
  eventSchema: output
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { token } = ctx.auth;
      const client = new PaystackClient({ token });
      if (ctx.input.state === null) return { events: [], updatedState: { start: Date.now() } };
      const saved = parseWithServiceError(
        checkpoint,
        ctx.input.state,
        'Invalid Paystack payment checkpoint.'
      );

      const end =
        saved.pending?.end ?? Math.min(Date.now() - 300_000, saved.start + 3_600_000);
      if (end <= saved.start) {
        if (saved.pending) throw fail('Invalid pending Paystack payment window.');
        return { events: [] };
      }
      const mode = token.startsWith('sk_test_') ? 'test' : 'live';
      const filters = {
        from: new Date(Math.max(0, saved.start - 2 * day)).toISOString(),
        to: new Date(end).toISOString(),
        status: 'success',
        perPage: pageSize,
        useCursor: true
      };
      const events = new Map<
        string,
        { payload: z.infer<typeof output>; idempotencyKey: string }
      >();
      let cursor = saved.pending?.cursor;
      const cursors = new Set([cursor]);
      for (let page = 1; page <= pageLimit; page++) {
        const result = await client.listTransactions({ ...filters, next: cursor });
        const rows = records(result.data);
        if (!result.meta || result.meta.page !== undefined || rows.length > pageSize)
          throw fail('Paystack returned invalid transaction pagination.');
        const { nextCursor } = pagination(result.meta);
        for (const raw of rows) {
          const payload = parseWithServiceError(
            output,
            {
              transactionId: exactId(raw.id),
              reference: raw.reference,
              status: raw.status,
              mode: raw.domain,
              amount: raw.amount,
              currency: raw.currency,
              paidAt: raw.paid_at ?? raw.paidAt
            },
            'Paystack returned an invalid successful payment.'
          );
          if (payload.mode !== mode)
            throw fail('Paystack returned a payment for the wrong mode.');
          const paid = Date.parse(payload.paidAt);
          if (paid < saved.start || paid >= end) continue;
          const idempotencyKey = eventKey(payload);
          events.set(idempotencyKey, { payload, idempotencyKey });
        }
        if (nextCursor === undefined || nextCursor === null)
          return { events: [...events.values()], updatedState: { start: end } };
        if (!nextCursor || nextCursor.length > 2048 || cursors.has(nextCursor))
          throw fail('Paystack did not advance the transaction cursor.');
        cursors.add(nextCursor);
        cursor = nextCursor;
      }
      return {
        events: [...events.values()],
        updatedState: { ...saved, pending: { end, cursor } }
      };
    }
  })
  .routingMatchers(async ctx => [{ credential: fingerprint(ctx.auth.token) }])
  .build();

export const paymentSucceeded = SlateTrigger.create(spec, {
  key: 'payment_succeeded',
  name: 'Payment Succeeded',
  description: 'A new successful Paystack payment is visible in the transaction list.'
})
  .triggerGroup(payments)
  .input(output)
  .output(output)
  .eventAttributes(['transactionId', 'reference', 'mode', 'currency'])
  .matches(payload => output.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'payment.succeeded',
    id: eventKey(input),
    output: input
  }))
  .build();
