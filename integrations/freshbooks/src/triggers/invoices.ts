import { anyOf, parseWithServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { FreshBooksClient, idOf } from '../lib/client';
import { invalid, unexpected } from '../lib/contracts';
import { spec } from '../spec';

const pageSize = 100;
const maxPages = 20;
const day = 86_400_000;
const overlapDays = 2;
const maxWindowDays = 7;
const dayIndex = (time: number) => Math.floor(time / day);
const dayDate = (index: number) => new Date(index * day).toISOString().slice(0, 10);
const updateTime = z.string().regex(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
const selectionSchema = z.object({
  accountId: z
    .string()
    .max(128)
    .regex(/^[A-Za-z0-9_-]+$/)
    .describe('An accounting account returned by Get Identity.')
});
const stateSchema = selectionSchema.extend({
  scanStartedAt: z
    .number()
    .int()
    .min(0)
    .max(Date.UTC(9999, 11, 30) - 1),
  invoices: z.record(z.string().regex(/^[1-9]\d*$/), updateTime),
  pending: z
    .object({ nextDay: z.number().int().nonnegative(), baseline: z.boolean() })
    .optional()
});
const invoiceSchema = z.object({
  updated: updateTime,
  invoice_number: z.string().nullish(),
  v3_status: z.string().nullish()
});
const eventSchema = selectionSchema.extend({
  invoiceId: z.number().int().positive(),
  invoiceNumber: z.string().optional(),
  status: z.string().optional(),
  updatedAt: updateTime
});
const eventId = (event: z.infer<typeof eventSchema>) =>
  `${event.accountId}:${event.invoiceId}:${event.updatedAt}`;

const readWindow = async (
  client: FreshBooksClient,
  accountId: string,
  from: string,
  until: string
) => {
  const snapshots = new Map<string, z.infer<typeof eventSchema>>();
  let total: number | undefined;
  let pages: number | undefined;
  for (let page = 1; page <= maxPages; page++) {
    const result = await client.list('invoices', {
      page,
      per_page: pageSize,
      'search[updated_min]': from,
      'search[updated_max]': until
    });
    if (
      result.currentPage !== page ||
      (total !== undefined && total !== result.totalCount) ||
      (pages !== undefined && pages !== result.totalPages)
    )
      unexpected();
    if (result.totalPages > maxPages || result.totalCount > maxPages * pageSize) return null;
    total = result.totalCount;
    pages = result.totalPages;
    for (const record of result.records) {
      const invoiceId = idOf('invoices', record);
      const invoice = parseWithServiceError(
        invoiceSchema,
        record,
        'FreshBooks returned an invalid invoice revision.'
      );
      if (snapshots.has(String(invoiceId))) unexpected();
      snapshots.set(String(invoiceId), {
        accountId,
        invoiceId,
        updatedAt: invoice.updated,
        invoiceNumber: invoice.invoice_number ?? undefined,
        status: invoice.v3_status ?? undefined
      });
    }
    if (page >= pages) break;
  }
  if (snapshots.size !== total) unexpected();
  return snapshots;
};

export const invoiceChanges = triggerGroup(spec, {
  key: 'invoice_changes',
  name: 'Invoice Changes',
  description:
    'Watch visible invoices for changes in a selected FreshBooks accounting account.',
  eventSchema,
  selectionSchema
})
  .selectionOptions({
    accountId: {
      list: async ctx => {
        if (ctx.input.pageToken !== null)
          invalid('FreshBooks account discovery does not use a page token.');
        const { memberships } = await new FreshBooksClient(ctx.auth).identity();
        const query = ctx.input.query?.toLowerCase();
        const options = new Map<string, { value: string; label: string }>();
        for (const membership of memberships) {
          if (!membership.accountId) continue;
          const label = membership.businessName ?? membership.accountId;
          if (!query || `${label} ${membership.accountId}`.toLowerCase().includes(query))
            options.set(membership.accountId, { value: membership.accountId, label });
        }
        return { options: [...options.values()], nextPageToken: null };
      }
    }
  })
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { accountId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a FreshBooks accounting account.'
      );
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid FreshBooks invoice polling state.'
            );
      if (state && state.accountId !== accountId)
        invalid('The invoice polling state belongs to a different FreshBooks account.');
      // Pin the sweep's upper date across retries and catch-up polls. Include tomorrow's
      // date because the provider's timestamps are local and do not include an offset.
      const scanStartedAt = state?.pending
        ? state.scanStartedAt
        : Math.max(Date.now(), state?.scanStartedAt ?? 0);
      const baseline = state?.pending?.baseline ?? !state;
      const fromDay =
        state?.pending?.nextDay ??
        Math.max(0, dayIndex(state?.scanStartedAt ?? scanStartedAt) - overlapDays);
      const sweepEnd = dayIndex(scanStartedAt) + 2;
      if (fromDay >= sweepEnd) invalid('Invalid FreshBooks invoice polling window.');

      const client = new FreshBooksClient(ctx.auth, { accountId });
      const from = dayDate(fromDay);
      let untilDay = Math.min(sweepEnd, fromDay + maxWindowDays);
      let snapshots = await readWindow(client, accountId, from, dayDate(untilDay));
      while (snapshots === null) {
        if (untilDay - fromDay === 1)
          invalid(
            `FreshBooks returned more than 20 pages or 2,000 invoices updated on ${from}.`
          );
        untilDay = fromDay + Math.floor((untilDay - fromDay) / 2);
        snapshots = await readWindow(client, accountId, from, dayDate(untilDay));
      }

      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      const until = dayDate(untilDay);
      // Retain revisions needed by unscanned windows or by the next sweep's overlap.
      const keepFrom = dayDate(
        Math.max(0, Math.min(untilDay, dayIndex(scanStartedAt) - overlapDays))
      );
      const invoices = Object.fromEntries(
        Object.entries(state?.invoices ?? {}).filter(([, updated]) => {
          const date = updated.slice(0, 10);
          return date >= keepFrom && (date < from || date >= until);
        })
      );
      for (const [id, payload] of snapshots) {
        // Timestamps carry no offset, so a boundary row may fall just before the window.
        if (payload.updatedAt.slice(0, 10) < from) continue;
        if (payload.updatedAt.slice(0, 10) >= keepFrom) invoices[id] = payload.updatedAt;
        if (!baseline && state?.invoices[id] !== payload.updatedAt)
          events.push({ payload, idempotencyKey: eventId(payload) });
      }
      return {
        events,
        updatedState: {
          accountId,
          scanStartedAt,
          invoices,
          ...(untilDay < sweepEnd ? { pending: { nextDay: untilDay, baseline } } : {})
        }
      };
    }
  })
  .routingMatchers(async ctx => {
    const { memberships } = await new FreshBooksClient(ctx.auth).identity();
    return [
      ...new Set(memberships.flatMap(item => (item.accountId ? [item.accountId] : [])))
    ].map(accountId => ({ accountId }));
  })
  .build();

export const invoiceChanged = SlateTrigger.create(spec, {
  key: 'invoice_changed',
  name: 'Invoice Changed',
  description: 'A new or revised FreshBooks invoice was observed during polling.'
})
  .triggerGroup(invoiceChanges)
  .scopes(anyOf('user:invoices:read'))
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['accountId', 'invoiceId', 'status'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'invoice.changed', id: eventId(input), output: input }))
  .build();
