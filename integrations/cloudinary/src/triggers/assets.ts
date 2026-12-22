import {
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { createClient } from '../lib/create-client';
import { resourceSchema } from '../lib/types';
import { fail, parse } from '../lib/validation';
import { spec } from '../spec';

const overlap = 15 * 60_000;
const lag = 2 * 60_000;
const pageSize = 500;
const pageLimit = 10;
const requestBudget = 24;
const maxForward = 60 * 60_000;
const date = z.iso.datetime({ offset: true });
const asset = resourceSchema
  .pick({
    assetId: true,
    publicId: true,
    resourceType: true,
    type: true,
    assetFolder: true
  })
  .extend({ createdAt: date });
const event = asset.extend({ event: z.literal('asset.created') });
const time = z.number().int().nonnegative();
const pendingSchema = z
  .object({ from: time, until: time, attemptUntil: time })
  .refine(window => window.from <= window.attemptUntil && window.attemptUntil <= window.until);
const stateSchema = z.object({
  environment: z.string(),
  start: time,
  through: time,
  seen: z.array(seenEntrySchema),
  pending: pendingSchema.optional()
});
const providerSecond = (ms: number) => Math.floor(ms / 1000);
const utc = (second: number) => new Date(second * 1000).toISOString().replace('.000Z', 'Z');

async function scan(
  client: ReturnType<typeof createClient>,
  from: number,
  until: number,
  pageBudget: number
) {
  const expression = `created_at>="${utc(providerSecond(from))}" AND created_at<"${utc(providerSecond(until) + 1)}"`;
  const cursors = new Set<string>();
  const assets: z.infer<typeof asset>[] = [];
  let nextCursor: string | undefined;
  for (let page = 1; page <= pageBudget; page++) {
    const result = await client.search({ expression, maxResults: pageSize, nextCursor });
    for (const resource of result.resources) {
      const item = parse(asset, resource);
      const at = Date.parse(item.createdAt);
      if (at >= from && at <= until) assets.push(item);
    }
    nextCursor = result.nextCursor;
    if (nextCursor === undefined) return { kind: 'complete' as const, pages: page, assets };
    if (!nextCursor || cursors.has(nextCursor))
      fail('Cloudinary returned an invalid Search cursor.');
    if (result.totalCount > pageSize * pageLimit)
      return { kind: 'dense' as const, pages: page };
    cursors.add(nextCursor);
  }
  return {
    kind: pageBudget >= pageLimit ? ('dense' as const) : ('budget' as const),
    pages: pageBudget
  };
}

export const assetEvents = triggerGroup(spec, {
  key: 'asset_events',
  name: 'Asset Events',
  eventSchema: event
})
  .routingMatchers(async ctx => [{ environment: createClient(ctx).baseUrl }])
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      const client = createClient(ctx);
      const now = Date.now();
      const state = ctx.input.state == null ? null : parse(stateSchema, ctx.input.state);
      if (!state || state.environment !== client.baseUrl) {
        return {
          events: [],
          updatedState: { environment: client.baseUrl, start: now, through: now, seen: [] }
        };
      }
      const until = Math.min(now - lag, state.through + maxForward);
      if (!state.pending && until <= state.through) return { events: [] };
      const window = state.pending ?? {
        from: Math.max(state.start + 1, state.through - overlap),
        until,
        attemptUntil: until
      };
      let budget = requestBudget;
      while (budget > 0) {
        const result = await scan(
          client,
          window.from,
          window.attemptUntil,
          Math.min(pageLimit, budget)
        );
        budget -= result.pages;
        if (result.kind === 'complete') {
          const seen = new Set(state.seen.map(entry => entry.key));
          const entries = [...state.seen];
          const events: { payload: z.infer<typeof event>; idempotencyKey: string }[] = [];
          for (const item of result.assets) {
            const idempotencyKey = `asset.created:${item.assetId}`;
            const key = seenEntryKey(idempotencyKey);
            if (seen.has(key)) continue;
            seen.add(key);
            entries.push({ key, at: Date.parse(item.createdAt) });
            events.push({ payload: { ...item, event: 'asset.created' }, idempotencyKey });
          }
          const through = Math.max(state.through, window.attemptUntil);
          const pending =
            window.attemptUntil === window.until
              ? undefined
              : {
                  from: window.attemptUntil + 1,
                  until: window.until,
                  attemptUntil: window.until
                };
          return {
            events,
            updatedState: {
              ...state,
              through,
              pending,
              seen: pruneSeenEntries(entries, {
                cutoff: through - overlap,
                maxEntries: 10_000,
                // Stable event IDs still deduplicate in the runtime after this cap.
                onOverflow: () => ctx.warn('cloudinary_asset_event_overlap_limit')
              })
            }
          };
        }
        if (result.kind === 'budget') break;
        const first = providerSecond(window.from);
        const last = providerSecond(window.attemptUntil);
        if (first === last)
          fail('Cloudinary returned more than 5,000 assets in a single Search second.');
        // Bisect on second boundaries so the two provider queries never share a bucket.
        window.attemptUntil = (first + Math.ceil((last - first) / 2)) * 1000 - 1;
      }
      // Remember the narrowed attempt, but commit no events or time checkpoint for it.
      return { events: [], updatedState: { ...state, pending: window } };
    }
  })
  .build();

export const assetCreated = SlateTrigger.create(spec, {
  key: 'asset_created',
  name: 'Asset Created'
})
  .triggerGroup(assetEvents)
  .input(event)
  .output(asset)
  .eventAttributes(['assetId', 'publicId', 'resourceType', 'type'])
  .matches(value => event.safeParse(value).success)
  .map(async ({ input: { event, ...output } }) => ({
    type: event,
    id: `${event}:${output.assetId}`,
    output
  }))
  .build();
