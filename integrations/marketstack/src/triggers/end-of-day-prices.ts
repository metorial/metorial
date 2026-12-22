import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const selection = z.object({
  symbol: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9][A-Z0-9.^_-]{0,31}$/)
    .describe('One stock symbol from Search Tickers.'),
  exchange: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9]{4}$/)
    .describe('Exchange MIC from List Exchanges, such as XNAS.')
});
const rowSchema = z.object({
  symbol: z.string(),
  exchange: z.string(),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}T/)
    .refine(date => Number.isFinite(Date.parse(date))),
  open: z.number().nullable(),
  high: z.number().nullable(),
  low: z.number().nullable(),
  close: z.number().nullable(),
  volume: z.number().nullable()
});
const eventSchema = rowSchema.omit({ date: true }).extend({ tradingDate: z.iso.date() });
const checkpoint = selection.extend({ connection: z.string(), tradingDate: z.iso.date() });
const fingerprint = (token: string) => createHash('sha256').update(token).digest('hex');
const eventId = (row: z.infer<typeof eventSchema>) =>
  `${row.exchange}:${row.symbol}:${row.tradingDate}`;
const limit = 100;
const dayMs = 86_400_000;

export const endOfDayPrices = triggerGroup(spec, {
  key: 'end_of_day_prices',
  name: 'End-of-Day Prices',
  description: 'Watch one listed stock for new daily price records.',
  selectionSchema: selection,
  eventSchema
})
  .routingMatchers(async ctx =>
    ctx.auth?.token ? [{ credentialId: fingerprint(ctx.auth.token) }] : []
  )
  .polling({
    intervalSeconds: 12 * 60 * 60,
    pollEvents: async ctx => {
      const { symbol, exchange } = parseWithServiceError(
        selection,
        ctx.input.selection,
        'Select one Marketstack symbol and exchange MIC.'
      );
      const token = ctx.auth?.token;
      if (!token?.trim()) throw createApiServiceError('Connect a Marketstack API key.');
      const connection = fingerprint(token);
      const previous =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'Invalid saved Marketstack checkpoint.'
            );
      const state =
        previous?.connection === connection &&
        previous.symbol === symbol &&
        previous.exchange === exchange
          ? previous
          : null;
      const now = Date.now();
      const today = new Date(now).toISOString().slice(0, 10);
      const cutoff = new Date(now - 90 * dayMs).toISOString().slice(0, 10);
      if (state && state.tradingDate < cutoff) ctx.warn('marketstack_eod_backfill_truncated');
      const client = new Client({ token });
      const byDate = new Map<string, z.infer<typeof eventSchema>>();
      let offset = 0;
      for (let index = 0; index < 3; index++) {
        const result = state
          ? await client.getEod({
              symbols: symbol,
              exchange,
              dateFrom: state.tradingDate < cutoff ? cutoff : state.tradingDate,
              dateTo: today,
              sort: 'ASC',
              limit,
              offset
            })
          : await client.getEodLatest({ symbols: symbol, exchange, limit, offset });
        for (const { date, ...row } of parseWithServiceError(
          z.array(rowSchema),
          result.data,
          'Marketstack returned invalid daily price records.'
        )) {
          if (row.symbol !== symbol || row.exchange !== exchange)
            throw createApiServiceError(
              'Marketstack returned a price for a different ticker or exchange.'
            );
          const tradingDate = parseWithServiceError(
            z.iso.date(),
            date.slice(0, 10),
            'Marketstack returned an invalid trading date.'
          );
          if (tradingDate <= today && (!state || tradingDate > state.tradingDate))
            byDate.set(tradingDate, { ...row, tradingDate });
        }
        const { offset: returnedOffset, count, total } = result.pagination;
        if (
          returnedOffset !== offset ||
          count !== result.data.length ||
          (count === 0 && offset < total)
        )
          throw createApiServiceError('Marketstack returned inconsistent price pagination.');
        offset += count;
        if (offset >= total) {
          const dates = [...byDate.keys()].sort();
          return {
            events: state
              ? dates.map(date => {
                  const payload = byDate.get(date)!;
                  return { payload, idempotencyKey: eventId(payload) };
                })
              : [],
            updatedState: {
              connection,
              symbol,
              exchange,
              tradingDate:
                dates.at(-1) ??
                state?.tradingDate ??
                new Date(now - dayMs).toISOString().slice(0, 10)
            }
          };
        }
      }
      throw createApiServiceError(
        'The Marketstack price window exceeds the polling page limit.'
      );
    }
  })
  .build();

export const endOfDayPricePublished = SlateTrigger.create(spec, {
  key: 'end_of_day_price_published',
  name: 'End-of-Day Price Published'
})
  .triggerGroup(endOfDayPrices)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['exchange', 'symbol'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'end_of_day_price.published',
    id: eventId(input),
    output: input
  }))
  .build();
