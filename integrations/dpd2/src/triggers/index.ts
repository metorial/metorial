import { SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { invalid } from '../lib/helpers';
import { spec } from '../spec';

const seconds = z.number().int().min(0).max(253_402_300_798);
const resourceId = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const eventSchema = z.object({
  purchaseId: resourceId,
  storefrontId: resourceId,
  createdAt: seconds,
  status: z.string().min(1),
  currency: z.string().optional(),
  total: z.string().optional()
});
const checkpoint = z.object({
  username: z.string(),
  through: seconds,
  scan: z.object({ until: seconds, page: z.number().int().min(1).max(101) }).optional()
});
const iso = (value: number) => new Date(value * 1000).toISOString();
const eventKey = (event: z.infer<typeof eventSchema>) =>
  `${event.storefrontId}:${event.purchaseId}`;

export const purchaseEvents = triggerGroup(spec, {
  key: 'purchase_events',
  name: 'Purchase Events',
  eventSchema
})
  .routingMatchers(async ctx => [{ username: ctx.auth.username.trim() }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const username = ctx.auth.username.trim();
      const now = Math.floor(Date.now() / 1000);
      if (ctx.input.state == null)
        return { events: [], updatedState: { username, through: now } };
      const saved = checkpoint.safeParse(ctx.input.state);
      if (!saved.success || saved.data.username !== username)
        throw invalid('The purchase checkpoint does not match this DPD account.');
      const { through, scan } = saved.data;
      let until = scan?.until ?? Math.min(now - 120, through + 3600);
      if (scan && (until <= through || until > through + 3600))
        throw invalid('The DPD purchase checkpoint has invalid time bounds.');
      if (until <= through) return { events: [] };
      const client = new Client(ctx.auth);
      const readPage = async (end: number, page: number) => {
        // DPD filters by creation time; a one-second upper pad covers both inclusive and exclusive APIs.
        const result = await client.listPurchaseEvents(iso(through), iso(end + 1), page);
        if (
          result.page !== page ||
          result.items.length > 100 ||
          (result.endOfResults && result.items.length !== 0)
        )
          throw invalid('DPD returned an invalid purchase page.');
        return result;
      };
      if (!scan) {
        // Probe before publishing any page so narrowing an oversized window never replays emitted rows.
        while (!(await readPage(until, 101)).endOfResults) {
          if (until === through + 1)
            throw invalid('A one-second DPD purchase window exceeds the 100 data-page limit.');
          until = through + Math.floor((until - through) / 2);
        }
      }
      const events = new Map<string, z.infer<typeof eventSchema>>();
      let page = scan?.page ?? 1;
      for (let reads = 0; reads < 10; reads++) {
        const result = await readPage(until, page);
        if (page === 101 && !result.endOfResults)
          throw invalid(
            'The DPD purchase window grew beyond 100 data pages and cannot safely advance.'
          );
        for (const row of result.items) {
          // DPD only documents `id` and `status` for list rows, so read the record when needed.
          const parsed = eventSchema.safeParse(
            row.createdAt === undefined || row.storefrontId === undefined
              ? await client.getPurchase(row.purchaseId)
              : row
          );
          if (!parsed.success) throw invalid('DPD returned an invalid purchase record.');
          if (parsed.data.createdAt > through && parsed.data.createdAt <= until)
            events.set(eventKey(parsed.data), parsed.data);
        }
        if (result.endOfResults)
          return {
            events: [...events].map(([idempotencyKey, payload]) => ({
              idempotencyKey,
              payload
            })),
            updatedState: { username, through: until }
          };
        if (result.nextPage !== page + 1)
          throw invalid('DPD did not advance purchase pagination.');
        page = result.nextPage;
      }
      return {
        events: [...events].map(([idempotencyKey, payload]) => ({ idempotencyKey, payload })),
        updatedState: { username, through, scan: { until, page } }
      };
    }
  })
  .build();

export const purchaseCreated = SlateTrigger.create(spec, {
  key: 'purchase_created',
  name: 'Purchase Created',
  description: 'A new purchase record was created, regardless of payment status.'
})
  .triggerGroup(purchaseEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['purchaseId', 'storefrontId', 'status'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'purchase.created', id: eventKey(input), output: input }))
  .build();
