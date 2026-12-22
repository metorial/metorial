import { parseWithServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { listAdministrations } from '../lib/administrations';
import { MoneybirdClient } from '../lib/client';
import { fail, invalidResponse } from '../lib/validation';
import { spec } from '../spec';

const recordId = z.string().regex(/^[1-9]\d{0,31}$/);
const version = z.string().regex(/^\d{1,32}$/);
// Bound both the compact ID/version state and the events returned with it.
const maxVersions = 8_000;
const batchSize = 500;
const overlap = 2 * 60 * 60 * 1000;
const timestamp = z.number().int().min(0).max(8_640_000_000_000_000);
const selectionSchema = z.object({
  administrationId: recordId.describe('An administration returned by List Administrations.')
});
const stateSchema = selectionSchema
  .extend({
    scanStartedAt: timestamp,
    invoices: z.record(recordId, version),
    pending: z
      .object({
        scanStartedAt: timestamp,
        remaining: z
          .array(recordId)
          .min(1)
          .max(maxVersions - batchSize)
      })
      .optional()
  })
  .refine(
    ({ scanStartedAt, invoices, pending }) =>
      Object.keys(invoices).length <= maxVersions &&
      (!pending ||
        (pending.scanStartedAt >= scanStartedAt &&
          pending.remaining.every(
            (id, index, ids) => Object.hasOwn(invoices, id) && id > (ids[index - 1] ?? '')
          )))
  );
type PollState = z.infer<typeof stateSchema>;
const eventSchema = selectionSchema.extend({ invoiceId: recordId, version });
const eventId = (event: z.infer<typeof eventSchema>) =>
  `${event.administrationId}:${event.invoiceId}:${event.version}`;
const emitBatch = (
  { administrationId, scanStartedAt, invoices }: PollState,
  snapshotStartedAt: number,
  changedIds: string[]
) => {
  const events = changedIds.slice(0, batchSize).map(invoiceId => {
    const version = invoices[invoiceId];
    if (version === undefined) throw invalidResponse();
    const payload = { administrationId, invoiceId, version };
    return { payload, idempotencyKey: eventId(payload) };
  });
  const remaining = changedIds.slice(batchSize);
  const updatedState: PollState = remaining.length
    ? {
        administrationId,
        scanStartedAt,
        invoices,
        pending: { scanStartedAt: snapshotStartedAt, remaining }
      }
    : { administrationId, scanStartedAt: snapshotStartedAt, invoices };
  return { events, updatedState };
};

export const salesInvoiceChanges = triggerGroup(spec, {
  key: 'sales_invoice_changes',
  name: 'Sales Invoice Changes',
  description: 'Watch sales invoice revisions in a selected Moneybird administration.',
  eventSchema,
  selectionSchema
})
  .selectionOptions({
    administrationId: {
      list: async ctx => {
        if (ctx.input.pageToken !== null)
          throw fail('Administration discovery does not use a page token.');
        const query = ctx.input.query?.toLowerCase();
        return {
          options: (await listAdministrations(ctx.auth.token))
            .filter(
              item =>
                !item.suspended &&
                (!query ||
                  `${item.name} ${item.administrationId}`.toLowerCase().includes(query))
            )
            .map(item => ({ value: item.administrationId, label: item.name })),
          nextPageToken: null
        };
      }
    }
  })
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { administrationId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a Moneybird administration.'
      );
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid Moneybird invoice polling state.'
            );
      if (state && state.administrationId !== administrationId)
        throw fail(
          'The invoice polling state belongs to a different Moneybird administration.'
        );
      // Drain the exact validated snapshot, without depending on provider order or
      // re-reading a changing list. The runtime commits this state with each batch.
      if (state?.pending)
        return emitBatch(state, state.pending.scanStartedAt, state.pending.remaining);

      const now = Math.max(Date.now(), state?.scanStartedAt ?? 0);
      // Start from the last successful request's start so a slow request cannot
      // move past concurrent writes. Overlap also allows for delayed indexing.
      const since = new Date(
        Math.max(0, (state?.scanStartedAt ?? now) - overlap)
      ).toISOString();
      const client = new MoneybirdClient({ ...ctx.auth, administrationId });
      const rows = await client.listSalesInvoiceVersions(since);
      if (rows.length > maxVersions)
        throw fail(
          `The Moneybird polling snapshot exceeds ${maxVersions} sales invoice versions.`
        );
      const invoices: Record<string, string> = {};
      const changedIds: string[] = [];
      for (const row of rows) {
        const payload = parseWithServiceError(
          eventSchema,
          { ...row, administrationId },
          'Moneybird returned an invalid sales invoice version.'
        );
        if (Object.hasOwn(invoices, payload.invoiceId)) throw invalidResponse();
        invoices[payload.invoiceId] = payload.version;
        if (state && state.invoices[payload.invoiceId] !== payload.version)
          changedIds.push(payload.invoiceId);
      }
      return emitBatch(
        { administrationId, scanStartedAt: state?.scanStartedAt ?? now, invoices },
        now,
        changedIds.sort()
      );
    }
  })
  .routingMatchers(async ctx =>
    (await listAdministrations(ctx.auth.token)).map(item => ({
      administrationId: item.administrationId
    }))
  )
  .build();

export const salesInvoiceChanged = SlateTrigger.create(spec, {
  key: 'sales_invoice_changed',
  name: 'Sales Invoice Changed',
  description: 'A new or revised Moneybird sales invoice was observed during polling.'
})
  .triggerGroup(salesInvoiceChanges)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['administrationId', 'invoiceId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'sales_invoice.changed',
    id: eventId(input),
    output: input
  }))
  .build();
