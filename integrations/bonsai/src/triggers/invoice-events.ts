import { parseWithServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const maxPages = 50;
const invoice = z
  .object({
    id: z.number().int(),
    invoice_number: z.string().nullish(),
    status: z.string().nullish(),
    total_amount: z.string().nullish(),
    currency: z.string().nullish(),
    client_name: z.string().nullish(),
    created_at: z.string().nullish()
  })
  .passthrough();
const page = z.object({
  data: z.array(invoice),
  meta: z.object({ pagination: z.object({ has_more: z.boolean() }).nullish() }).nullish()
});
const stateSchema = z.object({ lastId: z.number() });
const output = z.object({
  invoiceId: z.string(),
  invoiceNumber: z.string().nullable(),
  status: z.string().nullable(),
  totalAmount: z.string().nullable(),
  currency: z.string().nullable(),
  clientName: z.string().nullable(),
  invoice: z.record(z.string(), z.unknown())
});

export const invoiceEvents = triggerGroup(spec, {
  key: 'invoice_events',
  name: 'Invoice Events',
  description: 'Detects new invoices.',
  eventSchema: invoice
})
  .routingMatchers(async () => [])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved Bonsai invoice checkpoint is invalid.'
            );
      const client = new Client({ token: ctx.auth.token });
      const found = new Map<number, z.infer<typeof invoice>>();
      let lastId = state?.lastId ?? 0;
      for (let pageNumber = 1; pageNumber <= maxPages; pageNumber++) {
        const result = parseWithServiceError(
          page,
          await client.listInvoicePage(pageNumber),
          'Bonsai returned an invalid invoice page.'
        );
        const fresh = result.data.filter(row => row.id > (state?.lastId ?? 0));
        for (const row of fresh) {
          // The token opens the client's payment page, so it never leaves the poll.
          const { public_url_token: _, ...invoiceRow } = row;
          found.set(row.id, invoiceRow);
          lastId = Math.max(lastId, row.id);
        }
        if (!state || fresh.length < result.data.length || !result.meta?.pagination?.has_more)
          break;
        if (pageNumber === maxPages) ctx.warn('bonsai_invoice_poll_page_limit');
      }
      return {
        events: state
          ? [...found.values()].reverse().map(row => ({
              payload: row,
              idempotencyKey: `invoice:${row.id}`
            }))
          : [],
        updatedState: { lastId }
      };
    }
  })
  .build();

export const invoiceCreated = SlateTrigger.create(spec, {
  key: 'invoice_created',
  name: 'Invoice Created',
  description: 'A new invoice was created.'
})
  .triggerGroup(invoiceEvents)
  .input(invoice)
  .output(output)
  .eventAttributes(['invoiceId', 'status'])
  .matches(value => invoice.safeParse(value).success)
  .map(async ({ input }) => ({
    type: 'invoice.created',
    id: String(input.id),
    output: {
      invoiceId: String(input.id),
      invoiceNumber: input.invoice_number ?? null,
      status: input.status ?? null,
      totalAmount: input.total_amount ?? null,
      currency: input.currency ?? null,
      clientName: input.client_name ?? null,
      invoice: input
    }
  }))
  .build();
