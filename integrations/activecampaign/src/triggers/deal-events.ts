import { SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { activeCampaignServiceError as serviceError } from '../lib/errors';
import { spec } from '../spec';

const day = 86_400_000;
const settleMs = 120_000;
const pageSize = 100;
const pagesPerPoll = 3;
const id = z.string().regex(/^[1-9]\d*$/);
const originSchema = z.string().regex(/^https:\/\/[a-z0-9-]+\.api-[a-z]+\d+\.com$/);
const timestamp = z.string().datetime({ offset: true });
const ms = z
  .number()
  .int()
  .positive()
  .max(8_640_000_000_000_000 - 2 * day);
const position = z.object({ time: ms, id });
const window = z.object({
  until: ms,
  nextOffset: z.number().int().nonnegative(),
  anchor: position.nullable()
});
const checkpoint = z.object({ origin: originSchema, from: ms, window: window.optional() });
const deal = z.object({
  id,
  title: z.string(),
  group: id,
  stage: id,
  cdate: timestamp
});
const pageSchema = z.object({
  deals: z.array(deal).max(pageSize),
  meta: z.object({
    total: z
      .union([z.number(), z.string().regex(/^\d+$/).transform(Number)])
      .pipe(z.number().int().nonnegative())
  })
});
const output = z.object({
  dealId: id,
  title: z.string(),
  pipelineId: id,
  stageId: id,
  createdAt: timestamp
});
const eventSchema = output.extend({ origin: originSchema });
const getOrigin = (apiUrl: string) => {
  const parsed = originSchema.safeParse(
    apiUrl
      .trim()
      .toLowerCase()
      .replace(/\/+$/, '')
      .replace(/\/api\/3$/, '')
  );
  if (!parsed.success)
    throw serviceError('Use the ActiveCampaign API URL from Settings > Developer.');
  return parsed.data;
};
const eventId = (origin: string, dealId: string) => `${origin}:deal_add:${dealId}`;
const calendarDate = (time: number) => new Date(time).toISOString().slice(0, 10);
const comparePosition = (a: z.infer<typeof position>, b: z.infer<typeof position>) =>
  a.time - b.time || a.id.length - b.id.length || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export const dealEvents = triggerGroup(spec, {
  key: 'deal_events',
  name: 'Deal Events',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const origin = getOrigin(ctx.config.apiUrl);
      const now = Math.floor(Date.now() / 1000) * 1000;
      if (ctx.input.state === null) return { events: [], updatedState: { origin, from: now } };
      const saved = checkpoint.safeParse(ctx.input.state);
      if (!saved.success || saved.data.origin !== origin) {
        throw serviceError('Invalid ActiveCampaign deal checkpoint or account.');
      }
      const { from } = saved.data;
      const pending = saved.data.window ?? {
        until: Math.min(now - settleMs, from + day),
        nextOffset: 0,
        anchor: null
      };
      if (
        saved.data.window &&
        (pending.until <= from ||
          pending.until > from + day ||
          (pending.anchor === null) !== (pending.nextOffset === 0) ||
          (pending.anchor && pending.anchor.time >= pending.until))
      )
        throw serviceError('Invalid ActiveCampaign deal continuation.');
      if (pending.until <= from) return { events: [] };
      const { until } = pending;
      const client = new Client({ token: ctx.auth.token, apiUrl: origin });
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let { nextOffset, anchor } = pending;

      for (let i = 0; i < pagesPerPoll; i++) {
        // The API documents calendar-date filters, not sub-day precision. Overfetch
        // neighboring days for account timezones and apply the exact UTC fence locally.
        // Re-read the previous row to detect offset movement caused by a mutable list.
        const offset = anchor ? nextOffset - 1 : 0;
        const result = pageSchema.safeParse(
          await client.listDeals({
            'filters[created_after]': calendarDate(from - day),
            'filters[created_before]': calendarDate(until + 2 * day),
            'orders[cdate]': 'ASC',
            'orders[id]': 'ASC',
            offset,
            limit: pageSize
          })
        );
        if (!result.success) throw serviceError('Invalid ActiveCampaign deals page.');
        const { deals, meta } = result.data;
        const entries = deals.map(deal => ({
          deal,
          position: { time: Date.parse(deal.cdate), id: deal.id }
        }));
        const first = entries[0];
        if (anchor && (!first || comparePosition(anchor, first.position) !== 0)) {
          ctx.warn('activecampaign_deal_poll_page_changed');
          return {
            events: [],
            updatedState: { origin, from, window: { until, nextOffset: 0, anchor: null } }
          };
        }
        if (
          deals.length !== Math.min(pageSize, Math.max(meta.total - offset, 0)) ||
          entries.some((entry, index) => {
            const previous = entries[index - 1];
            return previous && comparePosition(previous.position, entry.position) >= 0;
          })
        )
          throw serviceError('ActiveCampaign deals page is incomplete or out of order.');

        for (const entry of anchor ? entries.slice(1) : entries) {
          if (entry.position.time >= until)
            return { events, updatedState: { origin, from: until } };
          if (entry.position.time < from) continue;
          const record = entry.deal;
          events.push({
            payload: {
              origin,
              dealId: record.id,
              title: record.title,
              pipelineId: record.group,
              stageId: record.stage,
              createdAt: record.cdate
            },
            idempotencyKey: eventId(origin, record.id)
          });
        }
        nextOffset = offset + deals.length;
        if (nextOffset >= meta.total) return { events, updatedState: { origin, from: until } };
        anchor = entries.at(-1)?.position ?? null;
        if (!anchor) throw serviceError('ActiveCampaign omitted a page of deals.');
      }
      return { events, updatedState: { origin, from, window: { until, nextOffset, anchor } } };
    }
  })
  .routingMatchers(async ctx => [{ origin: getOrigin(ctx.config.apiUrl) }])
  .build();

export const dealCreated = SlateTrigger.create(spec, {
  key: 'deal_created',
  name: 'Deal Created'
})
  .triggerGroup(dealEvents)
  .input(eventSchema)
  .output(output)
  .eventAttributes(['dealId', 'pipelineId', 'stageId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { origin, ...output } }) => ({
    type: 'deal.created',
    id: eventId(origin, output.dealId),
    output
  }))
  .build();
