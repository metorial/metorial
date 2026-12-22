import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { SimpleroClient } from '../lib/client';
import { spec } from '../spec';

const overlap = 5 * 60_000;
const maxPages = 20;
const id = z.union([z.number(), z.string().min(1)]);
const row = z
  .object({ id: id.nullish(), invoice_number: z.union([z.number(), z.string()]).nullish() })
  .passthrough();
const rows = z.array(row);
const stateSchema = z.object({ since: z.number(), seen: z.array(z.string()) });
const eventSchema = z.object({
  kind: z.enum(['contact', 'invoice']),
  recordId: z.string(),
  record: z.record(z.string(), z.unknown())
});
const output = z.object({
  recordId: z.string(),
  record: z.record(z.string(), z.unknown())
});

type Row = z.infer<typeof row>;

// Contact and purchase tokens, and the purchase links built from them, give private access.
const privateKeys = new Set(['token', 'purchase_url', 'edit_purchase_url']);
const redact = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(redact);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !privateKeys.has(key))
      .map(([key, item]) => [key, redact(item)])
  );
};

const readAll = async (
  read: (page: number) => Promise<unknown>,
  firstPage: number,
  size: number
) => {
  const found: Row[] = [];
  for (let page = firstPage; page < firstPage + maxPages; page++) {
    const result = parseWithServiceError(
      rows,
      await read(page),
      'Simplero returned an invalid list.'
    );
    found.push(...result);
    if (result.length < size) return found;
  }
  return null;
};

export const accountEvents = triggerGroup(spec, {
  key: 'account_events',
  name: 'Contact and Payment Events',
  description: 'Detects new contacts and paid invoices.',
  eventSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const now = Date.now();
      if (ctx.input.state == null)
        return { events: [], updatedState: { since: now, seen: [] } };
      const state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'The saved Simplero checkpoint is invalid.'
      );
      const client = new SimpleroClient({
        token: ctx.auth.token,
        userAgent: ctx.config.userAgent
      });
      let fromAt = state.since - overlap;
      let through = now;

      // A window with too many records is halved until it fits; the rest follows next poll.
      for (let attempt = 0; attempt < 12; attempt++) {
        const from = new Date(fromAt).toISOString();
        const to = new Date(through).toISOString();
        const contacts = await readAll(
          page => client.listContacts({ from, to, page, perPage: 100 }),
          0,
          100
        );
        const invoices =
          contacts &&
          (await readAll(
            page => client.listInvoices({ paidAtFrom: from, paidAtTo: to, page }),
            1,
            20
          ));
        if (!contacts || !invoices) {
          through = state.since + Math.floor((through - state.since) / 2);
          if (through <= state.since) break;
          // The overlap alone can hold more than one poll reads, so give it up to advance.
          if (through - state.since < 60_000) fromAt = state.since;
          continue;
        }

        const previous = new Set(state.seen);
        const seen = new Set<string>(fromAt === state.since ? state.seen : []);
        const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
        for (const [kind, list] of [
          ['contact', contacts],
          ['invoice', invoices]
        ] as const) {
          for (const record of list) {
            const recordId = String(record.id ?? record.invoice_number ?? '');
            if (!recordId) continue;
            const key = `${kind}:${recordId}`;
            if (!previous.has(key) && !events.some(event => event.idempotencyKey === key))
              events.push({
                payload: { kind, recordId, record: redact(record) as Row },
                idempotencyKey: key
              });
            seen.add(key);
          }
        }
        return { events, updatedState: { since: through, seen: [...seen] } };
      }
      throw createApiServiceError('Too much Simplero activity to read safely in one check.');
    }
  })
  .build();

const accountTrigger = (
  kind: 'contact' | 'invoice',
  key: string,
  name: string,
  type: string,
  description: string
) =>
  SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(accountEvents)
    .input(eventSchema)
    .output(output)
    .eventAttributes(['recordId'])
    .matches(value => eventSchema.safeParse(value).data?.kind === kind)
    .map(async ({ input }) => ({
      type,
      id: `${kind}:${input.recordId}`,
      output: { recordId: input.recordId, record: input.record }
    }))
    .build();

export const contactCreated = accountTrigger(
  'contact',
  'contact_created',
  'Contact Created',
  'contact.created',
  'A new contact was added.'
);
export const invoicePaid = accountTrigger(
  'invoice',
  'invoice_paid',
  'Invoice Paid',
  'invoice.paid',
  'An invoice was paid.'
);
