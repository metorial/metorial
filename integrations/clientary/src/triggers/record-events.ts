import { parseWithServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const maxPages = 20;
const record = z.object({ id: z.number().int() }).passthrough();
const pageCount = z.number().int().nullish();
const leadPage = z.object({ page_count: pageCount, leads: z.array(record) });
const invoicePage = z.object({ page_count: pageCount, invoices: z.array(record) });
const stateSchema = z.object({ lead: z.number(), invoice: z.number() });
const eventSchema = z.object({ kind: z.enum(['lead', 'invoice']), record });
const output = z.object({
  recordId: z.string(),
  record: z.record(z.string(), z.unknown())
});

type Row = z.infer<typeof record>;
// These invoice links open without a login.
const withoutPublicLinks = ({ client_view_url, pdf_url, ...invoice }: Row) => invoice;

export const recordEvents = triggerGroup(spec, {
  key: 'record_events',
  name: 'Lead and Invoice Events',
  description: 'Detects new leads and invoices.',
  eventSchema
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
              'The saved Clientary checkpoint is invalid.'
            );
      const client = new Client({ token: ctx.auth.token, subdomain: ctx.config.subdomain });

      // Both lists are newest first, so reading stops at the first known record.
      const readNew = async (
        after: number | undefined,
        read: (page: number) => Promise<{ rows: Row[]; pages: number }>
      ) => {
        const found = new Map<number, Row>();
        let last = after ?? 0;
        for (let page = 1; page <= maxPages; page++) {
          const { rows, pages } = await read(page);
          const fresh = rows.filter(row => row.id > (after ?? 0));
          for (const row of fresh) {
            found.set(row.id, row);
            last = Math.max(last, row.id);
          }
          if (after === undefined || fresh.length < rows.length || page >= pages) break;
          if (page === maxPages) ctx.warn('clientary_poll_page_limit');
        }
        return { rows: after === undefined ? [] : [...found.values()].reverse(), last };
      };

      const leads = await readNew(state?.lead, async page => {
        const result = parseWithServiceError(
          leadPage,
          await client.listLeads({ page }),
          'Clientary returned an invalid lead page.'
        );
        return { rows: result.leads, pages: result.page_count ?? 1 };
      });
      const invoices = await readNew(state?.invoice, async page => {
        const result = parseWithServiceError(
          invoicePage,
          await client.listInvoices({ page, sort: 'created_at' }),
          'Clientary returned an invalid invoice page.'
        );
        return { rows: result.invoices, pages: result.page_count ?? 1 };
      });

      return {
        events: [
          ...leads.rows.map(row => ({
            payload: { kind: 'lead' as const, record: row },
            idempotencyKey: `lead:${row.id}`
          })),
          ...invoices.rows.map(row => ({
            payload: { kind: 'invoice' as const, record: withoutPublicLinks(row) },
            idempotencyKey: `invoice:${row.id}`
          }))
        ],
        updatedState: { lead: leads.last, invoice: invoices.last }
      };
    }
  })
  .build();

const recordTrigger = (kind: 'lead' | 'invoice', name: string, description: string) =>
  SlateTrigger.create(spec, { key: `${kind}_created`, name, description })
    .triggerGroup(recordEvents)
    .input(eventSchema)
    .output(output)
    .eventAttributes(['recordId'])
    .matches(value => eventSchema.safeParse(value).data?.kind === kind)
    .map(async ({ input }) => ({
      type: `${kind}.created`,
      id: `${kind}:${input.record.id}`,
      output: { recordId: String(input.record.id), record: input.record }
    }))
    .build();

export const leadCreated = recordTrigger('lead', 'Lead Created', 'A new open lead was added.');
export const invoiceCreated = recordTrigger(
  'invoice',
  'Invoice Created',
  'A new invoice was created.'
);
