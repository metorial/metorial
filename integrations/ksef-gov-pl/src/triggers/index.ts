import { parseWithServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { KsefClient } from '../lib/client';
import { ksefValidationError } from '../lib/errors';
import { spec } from '../spec';

const selection = z.object({
  subjectType: z
    .enum(['Subject1', 'Subject2', 'Subject3', 'SubjectAuthorized'])
    .describe(
      'Invoice role: seller (Subject1), buyer (Subject2), third party (Subject3), or authorized party (SubjectAuthorized).'
    )
});
const identity = z.object({
  environment: z.enum(['TEST', 'DEMO', 'PRODUCTION']),
  contextType: z.string(),
  contextIdentifier: z.string()
});
const timestamp = z.string().datetime({ offset: true });
const metadata = z.object({
  ksefNumber: z.string().min(1),
  invoiceNumber: z.string(),
  issueDate: z.string(),
  permanentStorageDate: timestamp,
  seller: z.object({ nip: z.string() }),
  grossAmount: z.number(),
  currency: z.string(),
  invoiceType: z.string()
});
const page = z.object({
  permanentStorageHwmDate: timestamp,
  isTruncated: z.boolean(),
  hasMore: z.boolean(),
  invoices: z.array(metadata).max(250)
});
const event = metadata.extend(selection.shape);
const checkpoint = identity.extend(selection.shape).extend({ through: timestamp });
const output = event.omit({ seller: true }).extend({ sellerNip: z.string() });

// Date.parse truncates KSeF's submillisecond precision. Keep the fractional
// remainder when comparing inclusive boundary values with the saved watermark.
const timestampKey = (value: string) => {
  const fraction = /\.(\d+)/.exec(value)?.[1]?.slice(3) ?? '';
  return new Date(value).toISOString().replace('Z', fraction.replace(/0+$/, ''));
};
const oneDay = 86_400_000;

export const invoices = triggerGroup(spec, {
  key: 'invoices',
  name: 'KSeF Invoices',
  description: 'Watch newly stored invoices for a selected taxpayer role.',
  selectionSchema: selection,
  eventSchema: event
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { subjectType } = parseWithServiceError(
        selection,
        ctx.input.selection,
        'Choose a KSeF invoice party role.'
      );
      const scope = { ...identity.parse(ctx.auth), subjectType };
      if (ctx.input.state === null) {
        return { events: [], updatedState: { ...scope, through: new Date().toISOString() } };
      }
      const state = parseWithServiceError(
        checkpoint,
        ctx.input.state,
        'Invalid KSeF invoice polling checkpoint.'
      );
      if (
        state.environment !== scope.environment ||
        state.contextType !== scope.contextType ||
        state.contextIdentifier !== scope.contextIdentifier ||
        state.subjectType !== subjectType
      ) {
        throw ksefValidationError(
          'The invoice polling checkpoint belongs to a different taxpayer context or role.'
        );
      }
      const from = state.through;
      const lower = timestampKey(from);
      const lowerMs = Date.parse(from);
      let endMs = Math.min(Date.now(), lowerMs + oneDay);
      if (endMs <= lowerMs) return { events: [] };
      const client = new KsefClient(ctx.auth);
      let remaining = 12;
      // Narrow dense windows before checkpointing any data. Each attempt starts
      // at page zero and only a fully drained window can advance the watermark.
      while (remaining > 0) {
        const to = new Date(endMs).toISOString();
        const upper = timestampKey(to);
        const found = new Map<string, z.infer<typeof event>>();
        let through: string | undefined;
        for (let offset = 0; offset < 4 && remaining > 0; offset++) {
          remaining--;
          const result = parseWithServiceError(
            page,
            await client.request('Poll invoice metadata', 'POST', '/invoices/query/metadata', {
              query: { pageOffset: offset, pageSize: 250, sortOrder: 'Asc' },
              body: {
                subjectType,
                dateRange: {
                  dateType: 'PermanentStorage',
                  from,
                  to,
                  restrictToPermanentStorageHwmDate: true
                }
              },
              safeRead: true
            }),
            'KSeF returned invalid invoice metadata or no completeness watermark.'
          );
          const mark = timestampKey(result.permanentStorageHwmDate);
          const effectiveThrough = mark < upper ? result.permanentStorageHwmDate : to;
          if (through && timestampKey(through) !== timestampKey(effectiveThrough)) {
            throw ksefValidationError(
              'KSeF returned different completeness watermarks for the same window.'
            );
          }
          through = effectiveThrough;
          const bound = timestampKey(effectiveThrough);
          if (result.isTruncated) break;
          for (const invoice of result.invoices) {
            const storedAt = timestampKey(invoice.permanentStorageDate);
            if (storedAt < lower || storedAt > bound) {
              throw ksefValidationError(
                'KSeF returned an invoice outside the requested complete window.'
              );
            }
            if (storedAt > lower) found.set(invoice.ksefNumber, { ...invoice, subjectType });
          }
          if (!result.hasMore) {
            if (bound <= lower) return { events: [] };
            return {
              events: [...found.values()].map(payload => ({
                payload,
                idempotencyKey: payload.ksefNumber
              })),
              updatedState: { ...scope, through }
            };
          }
        }
        const narrowed = lowerMs + Math.floor((endMs - lowerMs) / 2);
        if (narrowed <= lowerMs) break;
        endMs = narrowed;
      }
      throw ksefValidationError(
        'The KSeF invoice window exceeded the paging budget; no polling checkpoint was advanced.'
      );
    }
  })
  .routingMatchers(async ({ auth }) => [identity.parse(auth)])
  .build();

export const invoiceRegistered = SlateTrigger.create(spec, {
  key: 'invoice_registered',
  name: 'Invoice Registered in KSeF'
})
  .triggerGroup(invoices)
  .input(event)
  .output(output)
  .eventAttributes(['ksefNumber', 'sellerNip', 'subjectType', 'invoiceType'])
  .matches(payload => event.safeParse(payload).success)
  .map(async ({ input: { seller, ...invoice } }) => ({
    type: 'invoice.registered',
    id: invoice.ksefNumber,
    output: { ...invoice, sellerNip: seller.nip }
  }))
  .build();
