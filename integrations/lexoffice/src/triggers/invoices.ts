import { setTimeout as pace } from 'node:timers/promises';
import { SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { fail, parse } from '../lib/validation';
import { spec } from '../spec';

const pageSize = 250;
const maxPages = 12;
const maxSeen = 2 * maxPages * pageSize;
const hour = 3_600_000;
const overlap = hour;
const settle = 5 * 60_000;
const lexwareCalendar = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' });
const time = z
  .number()
  .int()
  .min(0)
  .max(Date.UTC(9999, 0, 1));
const checkpoint = z
  .object({
    organizationId: z.guid(),
    activatedAt: time,
    through: time,
    seen: z.record(z.guid(), time)
  })
  .refine(
    ({ activatedAt, through, seen }) =>
      through >= activatedAt &&
      Object.keys(seen).length <= maxSeen &&
      Object.values(seen).every(
        at => at >= Math.max(activatedAt, through - overlap) && at < through
      )
  );
const eventSchema = z.object({
  organizationId: z.guid(),
  invoiceId: z.guid(),
  createdAt: z.iso.datetime({ offset: true }),
  voucherStatus: z.string().min(1),
  voucherNumber: z.string().optional()
});
type Invoice = z.infer<typeof eventSchema>;
const eventId = (row: Invoice) => `${row.organizationId}:${row.invoiceId}`;
const getOrganizationId = async (client: Client) =>
  parse(z.guid(), (await client.getProfile()).organizationId);

export const invoices = triggerGroup(spec, {
  key: 'invoices',
  name: 'Invoices',
  description: 'Watch for new invoices in the connected Lexware Office organization.',
  eventSchema
})
  .routingMatchers(async ctx => [
    { organizationId: await getOrganizationId(new Client(ctx.auth)) }
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const now = Date.now();
      const client = new Client(ctx.auth);
      const organizationId = await getOrganizationId(client);
      if (ctx.input.state == null)
        return {
          events: [],
          updatedState: { organizationId, activatedAt: now, through: now, seen: {} }
        };

      const saved = checkpoint.safeParse(ctx.input.state);
      if (!saved.success || saved.data.organizationId !== organizationId)
        fail(
          'The invoice polling checkpoint is invalid or belongs to a different Lexware organization.'
        );
      const { activatedAt, through, seen } = saved.data;
      // Re-read every newly covered instant on the next poll. When equal-count
      // insertions/deletions shift offsets, the metadata alone cannot detect it.
      const until = Math.min(now - settle, through + overlap);
      if (until <= through) return { events: [] };
      const from = Math.max(activatedAt, through - overlap);
      // Lexware filters by entire CET/CEST calendar days. Apply the precise
      // half-open creation interval locally after reading the complete result.
      const firstDate = lexwareCalendar.format(from);
      const lastDate = lexwareCalendar.format(until - 1);
      const events: { payload: Invoice; idempotencyKey: string }[] = [];
      const retainFrom = Math.max(activatedAt, until - overlap);
      const latestSeen = Object.fromEntries(
        Object.entries(seen).filter(([, at]) => at >= retainFrom)
      );
      const ids = new Set<string>();
      let total: number | undefined;
      let pages: number | undefined;
      let previousTime = -1;
      for (let page = 0; page < maxPages; page++) {
        // The API documents a two-request-per-second limit, including profile reads.
        await pace(550);
        const batch = await client.listInvoiceCreations(firstDate, lastDate, page, pageSize);
        if (batch.totalPages > maxPages || batch.totalElements > pageSize * maxPages)
          fail('The Lexware invoice polling window exceeds 12 pages or 3,000 invoices.');
        const pageCount = Math.ceil(batch.totalElements / pageSize);
        if (
          batch.number !== page ||
          batch.size !== pageSize ||
          batch.first !== (page === 0) ||
          batch.last !== page + 1 >= batch.totalPages ||
          (batch.totalPages !== pageCount && !(pageCount === 0 && batch.totalPages === 1)) ||
          batch.content.length !==
            Math.max(0, Math.min(pageSize, batch.totalElements - page * pageSize)) ||
          (total !== undefined && total !== batch.totalElements) ||
          (pages !== undefined && pages !== batch.totalPages)
        )
          fail('Lexware returned inconsistent invoice pagination; the scan must be retried.');
        total = batch.totalElements;
        pages = batch.totalPages;
        for (const row of batch.content) {
          const at = Date.parse(row.createdDate);
          if (!Number.isFinite(at))
            fail('Lexware returned an invalid invoice creation timestamp.');
          const localDate = lexwareCalendar.format(at);
          if (
            at < previousTime ||
            localDate < firstDate ||
            localDate > lastDate ||
            ids.has(row.id)
          )
            fail('Lexware returned unexpected invoice rows; the scan must be retried.');
          previousTime = at;
          ids.add(row.id);
          if (at < from || at >= until) continue;
          if (at >= retainFrom) latestSeen[row.id] = at;
          if (Object.hasOwn(seen, row.id)) continue;
          const payload = {
            organizationId,
            invoiceId: row.id,
            createdAt: row.createdDate,
            voucherStatus: row.voucherStatus,
            voucherNumber: row.voucherNumber ?? undefined
          };
          events.push({ payload, idempotencyKey: eventId(payload) });
        }
        if (batch.last) {
          if (Object.keys(latestSeen).length > maxSeen)
            fail('The Lexware invoice polling overlap exceeds the checkpoint size limit.');
          return {
            events,
            updatedState: { organizationId, activatedAt, through: until, seen: latestSeen }
          };
        }
      }
      return fail('Lexware did not finish the invoice scan within the page limit.');
    }
  })
  .build();

export const invoiceObserved = SlateTrigger.create(spec, {
  key: 'invoice_observed',
  name: 'New Invoice Observed',
  description: 'A newly created sales invoice was observed in Lexware Office.'
})
  .triggerGroup(invoices)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['organizationId', 'invoiceId', 'voucherStatus'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'invoice.observed', id: eventId(input), output: input }))
  .build();
