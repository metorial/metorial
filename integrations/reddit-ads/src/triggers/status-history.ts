import { anyOf, assertNewPageToken, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { RedditAdsClient } from '../lib/client';
import { invalid } from '../lib/contracts';
import { spec } from '../spec';

const windowMs = 900_000;
const settleMs = 300_000;
const maxPagesPerPoll = 4;
const maxWindowsPerPoll = 3;
const id = z.string().regex(/^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/);
const ms = z.number().int().nonnegative().max(8_640_000_000_000_000);
const selection = z.object({
  accountId: id.describe('Reddit ad account ID from list_ad_accounts.')
});
const checkpoint = selection.extend({
  from: ms,
  pending: z.object({ until: ms, pages: z.array(z.string().url()).min(1).max(100) }).optional()
});
const historyRow = z.object({
  cause: z.object({
    changed_at: z.string().datetime({ offset: true }),
    member_id: z.string().nullish()
  }),
  change: z.object({
    entity_id: id,
    entity_type: z.string().min(1),
    field_name: z.string().min(1),
    before_value: z.string().nullish(),
    after_value: z.string().nullish()
  })
});
const entity = z.enum(['AD', 'AD_GROUP', 'CAMPAIGN']);
const output = z.object({
  accountId: id,
  entityId: id,
  entityType: entity,
  fieldName: z.string().min(1),
  changedAt: z.string().datetime({ offset: true }),
  beforeValue: z.string().nullable(),
  afterValue: z.string().nullable()
});
const eventSchema = output.extend({ changeId: z.string().min(1) });
type Event = z.infer<typeof eventSchema>;

export const statusHistory = triggerGroup(spec, {
  key: 'status_history',
  name: 'Advertising Status History',
  eventSchema,
  selectionSchema: selection
})
  .routingMatchers(async ctx => [
    { actorId: (await new RedditAdsClient(ctx.auth).getMe()).id }
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const selected = selection.safeParse(ctx.input.selection);
      if (!selected.success) return invalid('Select an ad account from list_ad_accounts.');
      const { accountId } = selected.data;
      const now = Date.now();
      const client = new RedditAdsClient(ctx.auth, accountId);
      if (ctx.input.state === null)
        return { events: [], updatedState: { from: now, accountId } };
      const state = checkpoint.safeParse(ctx.input.state);
      if (!state.success || state.data.accountId !== accountId)
        return invalid(
          'The status-history checkpoint does not match the selected Reddit ad account.'
        );
      let { from, pending } = state.data;
      if (pending && (pending.until <= from || pending.until > from + windowMs))
        invalid('The Reddit status-history continuation has an invalid time range.');
      const settledThrough = now - settleMs;
      if (from >= settledThrough || (pending && pending.until > settledThrough))
        return { events: [] };

      const events = new Map<string, Event>();
      let pagesLeft = maxPagesPerPoll;
      for (let windows = 0; windows < maxWindowsPerPoll && pagesLeft > 0; windows++) {
        const until = pending?.until ?? Math.min(settledThrough, from + windowMs);
        if (until <= from) break;
        const startTime = new Date(from).toISOString();
        const endTime = new Date(until).toISOString();
        const pages = new Set(pending?.pages);
        let nextUrl = pending?.pages.at(-1);
        while (pagesLeft > 0) {
          pagesLeft--;
          const page = await client.statusHistory({
            startTime,
            endTime,
            pageSize: 100,
            nextUrl
          });
          for (const row of page.items) {
            const parsed = historyRow.safeParse(row);
            if (!parsed.success) {
              ctx.warn('reddit_ads_status_history_row_invalid');
              continue;
            }
            const { cause, change } = parsed.data;
            const entityType = entity.safeParse(change.entity_type);
            const at = Date.parse(cause.changed_at);
            if (!entityType.success || at < from || at >= until) continue;
            const payload = {
              accountId,
              entityId: change.entity_id,
              entityType: entityType.data,
              fieldName: change.field_name,
              changedAt: new Date(at).toISOString(),
              beforeValue: change.before_value ?? null,
              afterValue: change.after_value ?? null
            };
            // Reddit documents no history-row ID. Identical records share a
            // stable key; personal actor fields are not emitted.
            const changeId = seenEntryKey(JSON.stringify([payload, cause.member_id ?? null]));
            events.set(changeId, { ...payload, changeId });
          }
          nextUrl = page.nextUrl;
          if (!nextUrl) {
            from = until;
            pending = undefined;
            break;
          }
          assertNewPageToken(pages, nextUrl, () =>
            invalid('Reddit repeated a status-history page URL.')
          );
          if (pages.size > 100)
            invalid('Reddit exceeded the status-history pagination limit.');
        }
        if (nextUrl) pending = { until, pages: [...pages] };
      }
      return {
        events: [...events].map(([idempotencyKey, payload]) => ({ idempotencyKey, payload })),
        updatedState: pending ? { accountId, from, pending } : { accountId, from }
      };
    }
  })
  .build();

export const statusChanged = SlateTrigger.create(spec, {
  key: 'status_changed',
  name: 'Advertising Status Change Recorded'
})
  .triggerGroup(statusHistory)
  .scopes(anyOf('adsread'))
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['accountId', 'entityId', 'entityType', 'fieldName'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'advertising.status_changed',
    id: input.changeId,
    output: input
  }))
  .build();
