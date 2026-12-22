import {
  createApiServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { readContext } from '../lib/context';
import { getBaseUrl, requirePrivateResponse } from '../lib/helpers';
import { spec } from '../spec';

const day = 86_400_000;
const date = (value: number) => new Date(value).toISOString().slice(0, 10);
const maxEntries = 10_000;
const identity = z.object({
  environment: z.enum(['production', 'demo']),
  companyId: z.uuid()
});
const calendarDate = z.iso.date();
const outputSchema = z.object({
  payrollId: z.uuid(),
  companyId: z.uuid(),
  checkDate: calendarDate.nullable(),
  processedDate: calendarDate.nullable(),
  payPeriod: z.object({ startDate: calendarDate, endDate: calendarDate }).nullable()
});
const eventSchema = outputSchema.extend({ type: z.literal('payroll.processed') });
const rowSchema = z.object({
  payroll_uuid: z.uuid(),
  company_uuid: z.uuid(),
  processed: z.literal(true),
  check_date: calendarDate.nullish(),
  processed_date: calendarDate.nullish(),
  pay_period: z
    .object({ start_date: calendarDate.nullish(), end_date: calendarDate.nullish() })
    .nullish()
});
const stateSchema = identity.extend({ seen: z.array(seenEntrySchema).max(maxEntries) });
const eventId = (value: z.infer<typeof eventSchema>) =>
  `${value.companyId}:${value.payrollId}`;
const fail = (message: string) =>
  createApiServiceError(message, { reason: 'gusto_payroll_poll' });
type Auth = Parameters<typeof readContext>[0];
const getIdentity = async (auth: Auth) => {
  const context = await readContext(auth);
  const result = identity.safeParse({
    companyId: context.companyId,
    environment: auth.environment ?? 'production'
  });
  if (!result.success || !context.scopes.includes('payrolls:read'))
    throw fail('Payroll events require a Gusto company connection with payrolls:read.');
  return result.data;
};

export const payrollEvents = triggerGroup(spec, {
  key: 'payroll',
  name: 'Payroll',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const account = await getIdentity(ctx.auth);
      const state = stateSchema.nullable().safeParse(ctx.input.state ?? null);
      if (
        !state.success ||
        (state.data &&
          (state.data.companyId !== account.companyId ||
            state.data.environment !== account.environment))
      )
        throw fail('The payroll checkpoint does not match the Gusto company connection.');
      const client = new Client({
        token: ctx.auth.token,
        baseUrl: getBaseUrl(account.environment)
      });
      const now = Date.now();
      const filters = {
        processing_statuses: 'processed',
        payroll_types: 'regular',
        date_filter_by: 'check_date',
        start_date: date(now - 90 * day),
        end_date: date(now + 14 * day),
        per: 100
      };
      const seen = new Map((state.data?.seen ?? []).map(entry => [entry.key, entry] as const));
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let totalPages: number | undefined;
      for (let page = 1; page <= 10; page++) {
        const batch = await client.listPayrolls(account.companyId, { ...filters, page });
        const count = batch.pagination.totalPages;
        if (
          count === undefined ||
          count > 10 ||
          (count === 0 && batch.length) ||
          (batch.pagination.page !== undefined && batch.pagination.page !== page) ||
          (totalPages !== undefined && count !== totalPages) ||
          (page > count && count !== 0)
        )
          throw fail('Gusto did not return a complete, bounded payroll page sequence.');
        totalPages = count;
        for (const raw of batch) {
          const row = rowSchema.safeParse(raw);
          if (!row.success || row.data.company_uuid !== account.companyId)
            throw fail('Gusto returned an invalid processed payroll or a different company.');
          requirePrivateResponse(row.data, ctx.auth);
          const payroll = row.data;
          const startDate = payroll.pay_period?.start_date;
          const endDate = payroll.pay_period?.end_date;
          const payload = {
            type: 'payroll.processed' as const,
            companyId: payroll.company_uuid,
            payrollId: payroll.payroll_uuid,
            checkDate: payroll.check_date ?? null,
            processedDate: payroll.processed_date ?? null,
            payPeriod: startDate && endDate ? { startDate, endDate } : null
          };
          const idempotencyKey = eventId(payload);
          const key = seenEntryKey(idempotencyKey);
          if (state.data && !seen.has(key)) events.push({ payload, idempotencyKey });
          seen.set(key, { key, at: now });
        }
        if (page >= totalPages) break;
      }
      const entries = pruneSeenEntries(seen.values(), {
        cutoff: now - 105 * day,
        maxEntries,
        onOverflow: () => {
          throw fail('The Gusto payroll checkpoint exceeds 10,000 IDs.');
        }
      });
      return { events, updatedState: { ...account, seen: entries } };
    }
  })
  .routingMatchers(async ctx => [await getIdentity(ctx.auth)])
  .build();

export const payrollProcessed = SlateTrigger.create(spec, {
  key: 'payroll_processed',
  name: 'Regular Payroll Processed'
})
  .triggerGroup(payrollEvents)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['payrollId', 'companyId'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ({ input: { type, ...output } }) => ({
    type,
    id: eventId({ type, ...output }),
    output
  }))
  .build();
