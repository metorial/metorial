import {
  anyOf,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from '@slates/provider';
import { z } from 'zod';
import { xeroServiceError } from '../lib/errors';
import { createClientFromContext } from '../lib/helpers';
import { spec } from '../spec';

let minute = 60_000;
let overlap = 15 * minute;
let pageSize = 250;
let maxPages = 8;
let maxSeen = pageSize * maxPages;
let stateSchema = z
  .object({
    tenantId: z.uuid(),
    startedAt: z.number().int().nonnegative(),
    checkpoint: z.number().int().nonnegative(),
    seen: z.array(seenEntrySchema).max(maxSeen)
  })
  .refine(value => value.startedAt <= value.checkpoint);
let invoicePageSchema = z.object({
  Invoices: z
    .array(
      z.object({
        InvoiceID: z.uuid(),
        InvoiceNumber: z.string().nullish(),
        Type: z.enum(['ACCREC', 'ACCPAY']),
        Status: z.string().min(1),
        UpdatedDateUTC: z.string(),
        Contact: z.object({ ContactID: z.uuid().nullish() }).nullish()
      })
    )
    .max(pageSize)
});
let eventSchema = z.object({
  organisationId: z.uuid(),
  invoiceId: z.uuid(),
  invoiceNumber: z.string().optional(),
  invoiceType: z.enum(['ACCREC', 'ACCPAY']),
  status: z.string(),
  contactId: z.uuid().optional(),
  updatedAt: z.iso.datetime()
});

let getTenantId = (auth: { tenantId?: string }) => {
  let parsed = z.uuid().safeParse(auth.tenantId);
  if (!parsed.success) {
    throw xeroServiceError(
      'Invoice events require an OAuth connection to a Xero organisation.'
    );
  }
  return parsed.data.toLowerCase();
};

let parseDate = (value: string) => {
  let epoch = /^\/Date\((-?\d+)(?:[+-]\d{4})?\)\/$/.exec(value)?.[1];
  let iso = z.iso.datetime({ offset: true }).safeParse(value);
  let timestamp = epoch ? Number(epoch) : iso.success ? Date.parse(iso.data) : Number.NaN;
  if (!Number.isSafeInteger(timestamp) || timestamp < 0 || timestamp > 8.64e15) {
    throw xeroServiceError('Xero returned an invalid invoice UpdatedDateUTC value.');
  }
  return timestamp;
};

let eventId = (event: z.infer<typeof eventSchema>) =>
  `${event.organisationId}:${event.invoiceId}:${event.updatedAt}`;

export let invoiceChanges = triggerGroup(spec, {
  key: 'invoice_changes',
  name: 'Invoice Changes',
  description: 'Check the connected Xero organisation for modified invoices and bills.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let tenantId = getTenantId(ctx.auth);
      let now = Date.now();
      if (ctx.input.state == null) {
        return {
          events: [],
          updatedState: { tenantId, startedAt: now, checkpoint: now, seen: [] }
        };
      }
      let parsed = stateSchema.safeParse(ctx.input.state);
      if (!parsed.success || parsed.data.tenantId !== tenantId) {
        throw xeroServiceError(
          'The saved invoice checkpoint is invalid or belongs to another Xero organisation.'
        );
      }
      let state = parsed.data;
      // Allow recent changes time to become visible and catch up in bounded one-hour windows.
      let through = Math.min(now - 2 * minute, state.checkpoint + 60 * minute);
      if (through <= state.checkpoint) return { events: [] };
      let since = Math.max(state.startedAt, state.checkpoint - overlap);
      // If-Modified-Since has second precision and may exclude equal values.
      let modifiedAfter = new Date(Math.floor(since / 1000) * 1000 - 1000)
        .toISOString()
        .slice(0, 19);
      let client = createClientFromContext(ctx);
      let readPage = async (page: number) => {
        let response = invoicePageSchema.safeParse(
          await client.getInvoices({
            page,
            pageSize,
            modifiedAfter,
            order: 'UpdatedDateUTC ASC',
            summaryOnly: true
          })
        );
        if (!response.success)
          throw xeroServiceError('Xero returned an invalid invoice page.');
        return response.data.Invoices;
      };
      let shiftedInventory = () =>
        xeroServiceError(
          'The Xero invoice inventory shifted during paging; no checkpoint was advanced.'
        );
      let seen = new Map(state.seen.map(entry => [entry.key, entry]));
      let scannedInvoices = new Set<string>();
      let events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let previousTime = -1;
      let previousPage: Awaited<ReturnType<typeof readPage>> | undefined;
      for (let page = 1; page <= maxPages; page++) {
        let invoices = await readPage(page);
        if (previousPage) {
          // An edit can move a record out of the preceding offset page and pull
          // an unread invoice behind the current offset. Revalidate after
          // fetching this page, including when it ends the scan.
          let confirmed = await readPage(page - 1);
          if (
            previousPage.length !== confirmed.length ||
            previousPage.some((invoice, index) => {
              let current = confirmed[index];
              return (
                !current ||
                invoice.InvoiceID !== current.InvoiceID ||
                invoice.UpdatedDateUTC !== current.UpdatedDateUTC
              );
            })
          )
            throw shiftedInventory();
        }
        previousPage = invoices;
        let pastWindow = false;
        // Xero breaks ties between equal timestamps by InvoiceID.
        for (let invoice of invoices) {
          let invoiceId = invoice.InvoiceID.toLowerCase();
          if (scannedInvoices.has(invoiceId)) throw shiftedInventory();
          scannedInvoices.add(invoiceId);
          let timestamp = parseDate(invoice.UpdatedDateUTC);
          if (timestamp < previousTime) {
            throw xeroServiceError(
              'Xero returned invoices outside the expected timestamp order.'
            );
          }
          previousTime = timestamp;
          if (timestamp > through) {
            pastWindow = true;
            continue;
          }
          if (timestamp < since) continue;
          let payload = {
            organisationId: tenantId,
            invoiceId,
            invoiceNumber: invoice.InvoiceNumber ?? undefined,
            invoiceType: invoice.Type,
            status: invoice.Status,
            contactId: invoice.Contact?.ContactID?.toLowerCase(),
            updatedAt: new Date(timestamp).toISOString()
          };
          let idempotencyKey = eventId(payload);
          let key = seenEntryKey(idempotencyKey);
          if (seen.has(key)) continue;
          seen.set(key, { key, at: timestamp });
          events.push({ payload, idempotencyKey });
        }
        if (pastWindow || invoices.length < pageSize) {
          return {
            events,
            updatedState: {
              ...state,
              checkpoint: through,
              seen: pruneSeenEntries(seen.values(), {
                cutoff: through - overlap,
                maxEntries: maxSeen,
                onOverflow: () => ctx.warn({ message: 'xero_invoice_poll_overlap_limit' })
              })
            }
          };
        }
      }
      ctx.warn({ message: 'xero_invoice_poll_page_limit' });
      // Rows are oldest first, so a bulk change resumes from the last row read. Moving
      // startedAt drops the overlap once, which would otherwise fill the same pages.
      if (previousTime > since) {
        return {
          events,
          updatedState: {
            ...state,
            startedAt: previousTime,
            checkpoint: previousTime,
            seen: pruneSeenEntries(seen.values(), {
              cutoff: previousTime - overlap,
              maxEntries: maxSeen
            })
          }
        };
      }
      throw xeroServiceError(
        'The Xero invoice polling window exceeded the page limit; no checkpoint was advanced.'
      );
    }
  })
  .routingMatchers(async ctx => {
    let tenant = z.uuid().safeParse(ctx.auth.tenantId);
    return tenant.success ? [{ organisationId: tenant.data.toLowerCase() }] : [];
  })
  .build();

export let invoiceChanged = SlateTrigger.create(spec, {
  key: 'invoice_changed',
  name: 'Invoice Changed',
  description:
    'Receive a snapshot when Xero reports a modified sales invoice or purchase bill.'
})
  .triggerGroup(invoiceChanges)
  .authMethods(['oauth'])
  .scopes(
    anyOf(
      'accounting.invoices',
      'accounting.invoices.read',
      'accounting.transactions',
      'accounting.transactions.read'
    )
  )
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['organisationId', 'invoiceId', 'invoiceType', 'status', 'contactId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ctx => {
    if (getTenantId(ctx.auth) !== ctx.input.organisationId) {
      throw xeroServiceError('The invoice event belongs to another Xero organisation.');
    }
    return { type: 'invoice.changed', id: eventId(ctx.input), output: ctx.input };
  })
  .build();
