import {
  assertNewPageToken,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client, type ClientConfig } from '../lib/client';
import { invalid, responseError, routeId } from '../lib/validation';
import { spec } from '../spec';

const lookback = 86_400;
const pageSize = 100;
const maxPages = 20;
const maxSeen = pageSize * maxPages;
const epoch = z.number().int().min(0).max(8_640_000_000_000);
const epochInput = z.union([epoch, z.string().regex(/^\d+$/).transform(Number)]).pipe(epoch);
const invoiceId = z.string().regex(/^[1-9]\d*$/);
const row = z.object({
  id: z.union([z.number().int().positive().transform(String), invoiceId]),
  created_at: epochInput,
  number: z.string().nullish()
});
const identity = z.object({
  environment: z.enum(['production', 'sandbox']),
  accountName: z.string().min(1)
});
const stateSchema = identity.extend({
  activatedAt: epoch,
  seen: z.array(seenEntrySchema).max(maxSeen)
});
const eventSchema = identity.extend({
  invoiceId,
  number: z.string().nullable(),
  createdAt: z.iso.datetime()
});
const eventKey = (event: z.infer<typeof eventSchema>) =>
  JSON.stringify([event.environment, event.accountName, event.invoiceId]);
const account = async (auth: ClientConfig) => {
  const { accountName, environment } = await new Client(auth).authorization();
  return { accountName, environment };
};

export const invoices = triggerGroup(spec, {
  key: 'invoices',
  name: 'Invoices',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const current = await account(ctx.auth);
      const now = Math.floor(Date.now() / 1000);
      if (ctx.input.state == null)
        return { events: [], updatedState: { ...current, activatedAt: now, seen: [] } };

      const saved = stateSchema.safeParse(ctx.input.state);
      if (
        !saved.success ||
        saved.data.environment !== current.environment ||
        saved.data.accountName !== current.accountName ||
        saved.data.activatedAt > now
      )
        throw invalid('The invoice checkpoint does not match the connected Quaderno account.');

      const { activatedAt } = saved.data;
      const from = Math.max(activatedAt, now - lookback);
      const seen = new Map(
        saved.data.seen.filter(entry => entry.at >= from).map(entry => [entry.key, entry])
      );
      const client = new Client({ ...ctx.auth, ...current });
      const cursors = new Set<string>();
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let cursor: string | undefined;
      let previousTime = Number.POSITIVE_INFINITY;
      let complete = false;
      for (let page = 0; page < maxPages; page++) {
        const rows = await client.list('invoices', { limit: pageSize, createdBefore: cursor });
        if (rows.length > pageSize) throw responseError();
        for (const raw of rows) {
          const parsed = row.safeParse(raw);
          if (!parsed.success || parsed.data.created_at > previousTime) throw responseError();
          const { id, number, created_at: at } = parsed.data;
          previousTime = at;
          if (at < from) {
            complete = true;
            break;
          }
          if (at >= now) continue;
          const payload = {
            ...current,
            invoiceId: id,
            number: number ?? null,
            createdAt: new Date(at * 1000).toISOString()
          };
          const idempotencyKey = eventKey(payload);
          const key = seenEntryKey(idempotencyKey);
          if (seen.has(key)) continue;
          seen.set(key, { key, at });
          events.push({ payload, idempotencyKey });
        }
        if (complete) break;

        const { hasMore, nextCursor } = client.pagination;
        if (hasMore === false || (!nextCursor && hasMore !== true && rows.length < pageSize)) {
          complete = true;
          break;
        }
        const last = row.safeParse(rows.at(-1));
        if (!last.success) throw responseError();
        cursor = routeId(nextCursor ?? last.data.id);
        assertNewPageToken(cursors, cursor, responseError);
      }
      if (!complete) throw invalid('The recent Quaderno invoice window exceeds 20 pages.');
      return {
        events,
        updatedState: {
          ...current,
          activatedAt,
          seen: pruneSeenEntries(seen.values(), {
            cutoff: from,
            maxEntries: maxSeen,
            onOverflow: () => {
              throw invalid('The recent Quaderno invoice window exceeds 2,000 identities.');
            }
          })
        }
      };
    }
  })
  .routingMatchers(async ctx => [await account(ctx.auth)])
  .build();

export const invoiceObserved = SlateTrigger.create(spec, {
  key: 'invoice_observed',
  name: 'New Invoice Observed',
  description: 'A new invoice appeared in the connected Quaderno account.'
})
  .triggerGroup(invoices)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['accountName', 'invoiceId', 'environment'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'invoice.observed',
    id: eventKey(input),
    output: input
  }))
  .build();
