import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const day = 86_400_000;
const limit = 100;
const seenLimit = 3000;
const stamp = z
  .number()
  .int()
  .nonnegative()
  .max(8_640_000_000_000_000 - day);
const checkpoint = z.object({
  environment: z.string(),
  activatedAt: stamp,
  through: stamp,
  seen: z.array(seenEntrySchema).max(seenLimit)
});
const output = z.object({
  transactionId: z.string().regex(/^[1-9]\d{0,31}$/),
  reference: z.string().min(1),
  flutterwaveReference: z.string().min(1),
  status: z.literal('successful'),
  amount: z.number().nonnegative(),
  currency: z.string().min(1),
  paymentType: z.string().min(1),
  createdAt: z.iso.datetime({ offset: true }),
  environment: z.enum(['sandbox', 'production'])
});
const pageInfo = z.object({
  total: z.number().int().nonnegative(),
  current_page: z.number().int().nonnegative(),
  total_pages: z.number().int().nonnegative()
});
const fingerprint = (token: string, environment: string) =>
  createHash('sha256')
    .update(JSON.stringify([environment, token]))
    .digest('hex');
const date = (time: number) => new Date(time).toISOString().slice(0, 10);
const fail = (message: string) =>
  createApiServiceError(message, { reason: 'flutterwave_payment_poll' });
const eventKey = (event: z.infer<typeof output>) =>
  `${event.environment}:${event.transactionId}`;

export const payments = triggerGroup(spec, {
  key: 'payments',
  name: 'Payments',
  eventSchema: output
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { token } = ctx.auth;
      const { environment } = ctx.config;
      const client = new Client({ token, environment });
      if (ctx.input.state === null) {
        const now = Date.now();
        return {
          events: [],
          updatedState: { environment, activatedAt: now, through: now, seen: [] }
        };
      }
      const saved = parseWithServiceError(
        checkpoint,
        ctx.input.state,
        'Invalid Flutterwave payment checkpoint.'
      );
      if (saved.environment !== environment || saved.activatedAt > saved.through)
        throw fail('The payment checkpoint does not match the Flutterwave environment.');

      const end = Math.min(Date.now(), saved.through + day);
      if (end <= saved.through) return { events: [] };
      const start = Math.max(saved.activatedAt, saved.through - 2 * day);
      const seen = new Map(
        saved.seen.filter(entry => entry.at >= start).map(entry => [entry.key, entry.at])
      );
      const events: { payload: z.infer<typeof output>; idempotencyKey: string }[] = [];
      let firstPageInfo: z.infer<typeof pageInfo> | undefined;
      for (let page = 1; page <= limit; page++) {
        const result = await client.listSuccessfulPayments({
          from: date(start),
          to: date(end + day),
          page
        });
        const info = parseWithServiceError(
          pageInfo,
          result.meta?.page_info,
          'Flutterwave returned missing or invalid transaction pagination.'
        );
        firstPageInfo ??= info;
        if (
          !Array.isArray(result.data) ||
          info.total !== firstPageInfo.total ||
          info.total_pages !== firstPageInfo.total_pages ||
          (info.total_pages === 0
            ? page !== 1 ||
              info.total !== 0 ||
              result.data.length !== 0 ||
              info.current_page > 1
            : info.current_page !== page || page > info.total_pages)
        )
          throw fail('Flutterwave returned inconsistent transaction pagination.');
        if (info.total_pages > limit)
          throw fail(
            'Flutterwave payment polling exceeded the page limit; no progress was saved.'
          );
        for (const raw of result.data) {
          // The official listing example includes pending rows even with a success filter.
          if (raw?.status !== 'successful') continue;
          const parsed = output.safeParse({
            transactionId: Number.isSafeInteger(raw.id) ? String(raw.id) : raw.id,
            reference: raw.tx_ref,
            flutterwaveReference: raw.flw_ref,
            status: raw.status,
            amount: raw.amount,
            currency: raw.currency,
            paymentType: raw.payment_type,
            createdAt: raw.created_at,
            environment
          });
          if (!parsed.success) {
            ctx.warn('flutterwave_payment_poll_row_invalid');
            continue;
          }
          const payload = parsed.data;
          const created = Date.parse(payload.createdAt);
          const key = eventKey(payload);
          if (created < start || created >= end || seen.has(key)) continue;
          seen.set(key, created);
          events.push({ payload, idempotencyKey: key });
        }
        if (page >= firstPageInfo.total_pages) {
          const pruneBefore = Math.max(saved.activatedAt, end - 2 * day);
          const entries = [...seen].filter(([, at]) => at >= pruneBefore);
          if (entries.length > seenLimit)
            throw fail(
              'Flutterwave payment polling exceeded the checkpoint capacity; no progress was saved.'
            );
          return {
            events,
            updatedState: {
              ...saved,
              through: end,
              seen: entries.map(([key, at]) => ({ key, at }))
            }
          };
        }
      }
      throw fail('Flutterwave payment polling did not finish.');
    }
  })
  .routingMatchers(async ctx => [
    { credential: fingerprint(ctx.auth.token, ctx.config.environment) }
  ])
  .build();

export const paymentSucceeded = SlateTrigger.create(spec, {
  key: 'payment_succeeded',
  name: 'Payment Succeeded',
  description: 'A recent Flutterwave API v3 payment is observed as successful.'
})
  .triggerGroup(payments)
  .input(output)
  .output(output)
  .eventAttributes(['transactionId', 'reference', 'environment', 'currency'])
  .matches(payload => output.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'payment.succeeded',
    id: eventKey(input),
    output: input
  }))
  .build();
