import {
  assertNewPageToken,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { invalid } from '../lib/errors';
import { spec } from '../spec';

const lookback = 3 * 86_400_000;
const maxSeen = 5000;
const ms = z.number().int().nonnegative().max(8_640_000_000_000_000);
const checkpoint = z.object({
  activatedAt: ms,
  seen: z.array(seenEntrySchema).max(maxSeen),
  pending: z
    .object({ until: ms, cursors: z.array(z.string().min(1)).min(1).max(100) })
    .optional()
});
const output = z.object({
  instanceId: z.string().min(1),
  campaignId: z.number().int().safe(),
  postId: z.number().int().safe(),
  creatorId: z.number().int().safe().nullable(),
  contentType: z.string().nullable(),
  postDate: z.string().datetime({ offset: true })
});
type Event = z.infer<typeof output>;
const eventKey = (event: Event) =>
  JSON.stringify([event.instanceId, event.campaignId, event.postId]);
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const requireV2 = (apiVersion?: string) => {
  if (apiVersion !== 'v2')
    throw invalid('Post events require a Later Reporting API v2 connection.');
};
const repeatedCursor = () => invalid('Later repeated a reporting cursor.');

export const reporting = triggerGroup(spec, {
  key: 'post_reporting',
  name: 'Reported Posts',
  eventSchema: output
})
  .routingMatchers(async ctx => {
    requireV2(ctx.auth.apiVersion);
    const client = new Client(ctx.auth);
    const ids = new Set<string>();
    const cursors = new Set<string>();
    let nextCursor: string | undefined;
    for (let i = 0; i < 10; i++) {
      const page = await client.listInstances({ limit: 100, nextCursor });
      for (const id of page.instanceIds) ids.add(id);
      if (page.nextCursor === null) return [...ids].map(instanceId => ({ instanceId }));
      if (!page.nextCursor) throw invalid('Later returned an empty instance cursor.');
      assertNewPageToken(cursors, page.nextCursor, repeatedCursor);
      nextCursor = page.nextCursor;
    }
    throw invalid('Later exceeded the instance discovery limit.');
  })
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      requireV2(ctx.auth.apiVersion);
      const now = Date.now();
      if (ctx.input.state === null)
        return { events: [], updatedState: { activatedAt: now, seen: [] } };
      const state = checkpoint.safeParse(ctx.input.state);
      if (!state.success) throw invalid('The Later post reporting checkpoint is invalid.');
      const { activatedAt, pending } = state.data;
      const until = pending?.until ?? now;
      const from = Math.max(activatedAt, until - lookback);
      if (pending && (until <= activatedAt || until > now))
        throw invalid('The Later post reporting continuation has an invalid time range.');
      if (until <= from) return { events: [] };
      const client = new Client(ctx.auth);
      const seen = new Map(
        state.data.seen.filter(entry => entry.at >= from).map(entry => [entry.key, entry])
      );
      const cursors = new Set(pending?.cursors);
      let nextCursor = pending?.cursors.at(-1);
      const events: { payload: Event; idempotencyKey: string }[] = [];
      for (let i = 0; i < 4; i++) {
        const page = await client.getAnalytics({
          level: 'post',
          startDate: day(from),
          endDate: day(until),
          dateBasis: 'post_date',
          metrics: ['impressions'],
          sortProperty: 'postDate',
          sortDirection: 'ASC',
          limit: 100,
          nextCursor
        });
        for (const row of page.items) {
          const parsed = output.safeParse(row);
          if (!parsed.success) throw invalid('Later returned invalid reported post metadata.');
          const at = Date.parse(parsed.data.postDate);
          if (at < from || at >= until) continue;
          const idempotencyKey = eventKey(parsed.data);
          const key = seenEntryKey(idempotencyKey);
          if (seen.has(key)) continue;
          seen.set(key, { key, at });
          events.push({ payload: parsed.data, idempotencyKey });
        }
        if (page.nextCursor === '') throw invalid('Later returned an empty reporting cursor.');
        nextCursor = page.nextCursor ?? undefined;
        if (!nextCursor) break;
        assertNewPageToken(cursors, nextCursor, repeatedCursor);
        if (cursors.size > 100)
          throw invalid('Later exceeded the post reporting pagination limit.');
      }
      return {
        events,
        updatedState: {
          activatedAt,
          seen: pruneSeenEntries(seen.values(), {
            cutoff: from,
            maxEntries: maxSeen,
            onOverflow: () => ctx.warn('later_post_reporting_dedup_limit')
          }),
          ...(nextCursor ? { pending: { until, cursors: [...cursors] } } : {})
        }
      };
    }
  })
  .build();

export const postReported = SlateTrigger.create(spec, {
  key: 'post_reported',
  name: 'Post Appeared in Reporting'
})
  .triggerGroup(reporting)
  .input(output)
  .output(output)
  .eventAttributes(['instanceId', 'campaignId', 'postId', 'contentType'])
  .matches(payload => output.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'post.reported', id: eventKey(input), output: input }))
  .build();
