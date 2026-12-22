import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { createClient } from '../lib/client';
import { spec } from '../spec';

const overlap = 5 * 60_000;
const maxPages = 10;
const kinds = ['contact', 'invoice'] as const;
const row = z
  .object({ url: z.string().min(1), created_at: z.string(), updated_at: z.string() })
  .passthrough();
const eventSchema = z.object({
  kind: z.enum(kinds),
  change: z.enum(['created', 'updated']),
  record: row
});
const checkpoint = z.object({
  baseline: z.number(),
  since: z.record(z.enum(kinds), z.number()),
  seen: z.array(z.tuple([z.string(), z.number()]))
});

export const recordChanges = triggerGroup(spec, {
  key: 'record_changes',
  name: 'Contact and Invoice Changes',
  eventSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const now = Date.now();
      if (ctx.input.state == null)
        return {
          events: [],
          updatedState: { baseline: now, since: { contact: now, invoice: now }, seen: [] }
        };
      const state = parseWithServiceError(
        checkpoint,
        ctx.input.state,
        'The saved FreeAgent checkpoint is invalid.'
      );
      const client = createClient(ctx);
      const seen = new Map(state.seen);
      const since = { ...state.since };
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      for (const kind of kinds) {
        const from = Math.max(state.baseline, state.since[kind] - overlap);
        let latest = now;
        for (let page = 1; page <= maxPages; page++) {
          const params = {
            view: 'all',
            sort: 'updated_at',
            updatedSince: new Date(from).toISOString(),
            page,
            perPage: 100
          };
          const rows = parseWithServiceError(
            z.array(row),
            kind === 'contact'
              ? await client.listContacts(params)
              : await client.listInvoices(params),
            'FreeAgent returned an invalid record list.'
          );
          for (const record of rows) {
            const at = Date.parse(record.updated_at);
            const key = `${record.url}:${record.updated_at}`;
            if (at < from || seen.has(key)) continue;
            seen.set(key, at);
            const change = Date.parse(record.created_at) >= from ? 'created' : 'updated';
            // The online payment link opens the invoice without a login.
            const { payment_url, ...safe } = record;
            events.push({ payload: { kind, change, record: safe }, idempotencyKey: key });
          }
          if (rows.length < 100) {
            latest = now;
            break;
          }
          // Results are oldest first: a bounded read resumes at the last row next time. The
          // overlap is added back so that a burst of changes cannot repeat the same pages.
          latest =
            Math.max(Date.parse(rows[rows.length - 1]!.updated_at), from + 1000) + overlap;
        }
        since[kind] = latest;
      }
      const floor = Math.min(since.contact, since.invoice) - overlap;
      return {
        events,
        updatedState: {
          baseline: state.baseline,
          since,
          seen: [...seen].filter(([, at]) => at >= floor)
        }
      };
    }
  })
  .build();

const text = (value: unknown) => (typeof value === 'string' ? value : undefined);

export const contactChanged = SlateTrigger.create(spec, {
  key: 'contact_changed',
  name: 'Contact Created or Updated'
})
  .triggerGroup(recordChanges)
  .input(eventSchema)
  .output(
    z.object({
      contactUrl: z.string(),
      change: z.enum(['created', 'updated']),
      firstName: z.string().optional(),
      lastName: z.string().optional(),
      organisationName: z.string().optional(),
      email: z.string().optional(),
      updatedAt: z.string()
    })
  )
  .eventAttributes(['change'])
  .matches(payload => eventSchema.safeParse(payload).data?.kind === 'contact')
  .map(async ({ input: { record, change } }) => ({
    type: `contact.${change}`,
    id: `${record.url}:${record.updated_at}`,
    output: {
      contactUrl: record.url,
      change,
      firstName: text(record.first_name),
      lastName: text(record.last_name),
      organisationName: text(record.organisation_name),
      email: text(record.email),
      updatedAt: record.updated_at
    }
  }))
  .build();

export const invoiceChanged = SlateTrigger.create(spec, {
  key: 'invoice_changed',
  name: 'Invoice Created or Updated',
  description:
    'An invoice was created or changed, including status changes such as being paid.'
})
  .triggerGroup(recordChanges)
  .input(eventSchema)
  .output(
    z.object({
      invoiceUrl: z.string(),
      change: z.enum(['created', 'updated']),
      reference: z.string().optional(),
      status: z.string().optional(),
      contactUrl: z.string().optional(),
      totalValue: z.string().optional(),
      currency: z.string().optional(),
      dueOn: z.string().optional(),
      updatedAt: z.string()
    })
  )
  .eventAttributes(['change', 'status', 'contactUrl'])
  .matches(payload => eventSchema.safeParse(payload).data?.kind === 'invoice')
  .map(async ({ input: { record, change } }) => ({
    type: `invoice.${change}`,
    id: `${record.url}:${record.updated_at}`,
    output: {
      invoiceUrl: record.url,
      change,
      reference: text(record.reference),
      status: text(record.status),
      contactUrl: text(record.contact),
      totalValue: text(record.total_value),
      currency: text(record.currency),
      dueOn: text(record.due_on),
      updatedAt: record.updated_at
    }
  }))
  .build();
