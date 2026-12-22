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

const text = z.string().min(1);
const time = z.iso.datetime({ offset: true });
const invoice = z.object({
  invoiceId: text,
  invoiceNumber: text.optional(),
  status: text,
  fullyPaidDate: time.nullish(),
  customerExternalId: text.nullish(),
  currencyCode: text.optional(),
  amountPaid: z.number().optional()
});
const output = z.object({
  organisationId: text,
  invoiceId: text,
  invoiceNumber: text.optional(),
  customerExternalId: text.optional(),
  date: time,
  details: z.record(z.string(), z.unknown())
});
const eventSchema = output.extend({ eventId: text });
type Event = z.infer<typeof eventSchema>;
const checkpoint = z.object({
  organisationId: text,
  startedAt: z.number().int().nonnegative(),
  checkedAt: z.number().int().nonnegative(),
  seen: z.array(z.object({ id: text, at: z.number().int().nonnegative() }))
});
const pageContract = z.object({
  page: z.number().int().nonnegative(),
  size: z.number().int().positive(),
  total: z.number().int().nonnegative(),
  data: z.array(z.unknown())
});
const limit = 100;
const pageBudget = 25;
const overlap = 24 * 60 * 60 * 1000;

const organisation = async (client: Client) =>
  parseWithServiceError(
    z.object({ id: text }),
    await client.getOrganisation(),
    'Chaser did not return an organisation ID.'
  );
const makeEvent = (data: z.infer<typeof output>, identity: unknown): Event => ({
  ...data,
  eventId: createHash('sha256')
    .update(JSON.stringify(['invoice_paid', data.organisationId, data.invoiceId, identity]))
    .digest('hex')
});

const readPages = async (
  getPage: (page: number) => Promise<unknown>,
  consume: (row: unknown) => void
) => {
  let firstTotal: number | undefined;
  for (let page = 0; page < pageBudget; page++) {
    const result = parseWithServiceError(
      pageContract,
      await getPage(page),
      'Chaser returned an invalid invoice page.'
    );
    firstTotal ??= result.total;
    const expectedSize = Math.min(limit, Math.max(0, firstTotal - page * limit));
    if (
      result.page !== page ||
      result.size > limit ||
      result.total !== firstTotal ||
      result.data.length !== expectedSize
    )
      throw createApiServiceError(
        'The Chaser invoice list changed while polling; retry the full window.'
      );
    for (const row of result.data) consume(row);
    if ((page + 1) * limit >= firstTotal) return;
  }
  throw createApiServiceError('The Chaser invoice polling window exceeded 2,500 records.');
};

// https://openapi.chaserhq.com/docs/json — GET /v1/invoices
export const invoicePayments = triggerGroup(spec, {
  key: 'invoice_payments',
  name: 'Invoice Payments',
  description: 'Checks for newly paid invoices.',
  eventSchema
})
  .routingMatchers(async ({ auth }) => [
    { organisationId: (await organisation(new Client(auth))).id }
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ({ auth, input }) => {
      const client = new Client(auth);
      const { id: organisationId } = await organisation(client);
      const now = Date.now();
      const state =
        input.state == null
          ? null
          : parseWithServiceError(
              checkpoint,
              input.state,
              'Invalid Chaser invoice event checkpoint.'
            );
      if (!state || state.organisationId !== organisationId)
        return {
          events: [],
          updatedState: { organisationId, startedAt: now, checkedAt: now, seen: [] }
        };

      const since = Math.max(state.startedAt, state.checkedAt - overlap);
      const seen = new Map(state.seen.map(event => [event.id, event.at]));
      const matches: Event[] = [];
      const collect = (event: Event) => {
        const at = Date.parse(event.date);
        if (at < since || at > now || seen.has(event.eventId)) return;
        seen.set(event.eventId, at);
        matches.push(event);
      };
      await readPages(
        async page => {
          const result = await client.listInvoices({
            page,
            limit,
            filters: {
              status: 'PAID',
              fullyPaidDate: {
                gte: new Date(since).toISOString(),
                lte: new Date(now).toISOString()
              }
            }
          });
          return {
            page: result.pageNumber,
            size: result.pageSize,
            total: result.totalCount,
            data: result.data
          };
        },
        raw => {
          const row = parseWithServiceError(
            invoice,
            raw,
            'Chaser returned an invalid invoice.'
          );
          if (row.status !== 'PAID' || !row.fullyPaidDate) return;
          collect(
            makeEvent(
              {
                organisationId,
                invoiceId: row.invoiceId,
                invoiceNumber: row.invoiceNumber,
                customerExternalId: row.customerExternalId ?? undefined,
                date: row.fullyPaidDate,
                details: { amountPaid: row.amountPaid, currencyCode: row.currencyCode }
              },
              Date.parse(row.fullyPaidDate)
            )
          );
        }
      );
      return {
        events: matches.map(payload => ({ payload, idempotencyKey: payload.eventId })),
        updatedState: {
          ...state,
          checkedAt: now,
          seen: [...seen]
            .filter(([, at]) => at >= now - overlap)
            .map(([id, at]) => ({ id, at }))
        }
      };
    }
  })
  .build();

export const invoicePaid = SlateTrigger.create(spec, {
  key: 'invoice_paid',
  name: 'Invoice Paid',
  description: 'An invoice was marked fully paid.'
})
  .triggerGroup(invoicePayments)
  .input(eventSchema)
  .output(output)
  .eventAttributes(['organisationId', 'invoiceId', 'customerExternalId'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ({ input: { eventId, ...output } }) => ({
    type: 'invoice.paid',
    id: eventId,
    output
  }))
  .build();
