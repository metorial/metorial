import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { getAttributes, getCollection, requireRecord } from '../lib/response';
import { spec } from '../spec';

const PER_PAGE = 250;
const PAGE_BUDGET = 40;

const selectionSchema = z.object({
  projectName: z
    .string()
    .min(1)
    .describe('Name of the project to watch. Find it with list_projects.')
});
const stateSchema = z.object({
  identity: z.string(),
  ranks: z.record(z.string(), z.string())
});
const eventSchema = z.object({
  eventId: z.string(),
  projectName: z.string(),
  keywordId: z.string(),
  keyword: z.string().nullable(),
  trackedUrl: z.string().nullable(),
  rankingUrl: z.string().nullable(),
  region: z.string().nullable(),
  previousRank: z.number().nullable(),
  currentRank: z.number().nullable()
});

const text = (value: unknown) => (typeof value === 'string' ? value : null);
// "OTR" (out of the tracked results) and 0 both mean unranked.
const rank = (value: unknown) => (typeof value === 'number' && value > 0 ? value : null);

export const rankEvents = triggerGroup(spec, {
  key: 'rank_events',
  name: 'Ranking Events',
  eventSchema,
  selectionSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { projectName } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection ?? {},
        'Select a Keyword.com project to watch.'
      );
      const identity = seenEntryKey(projectName);
      let state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved Keyword.com ranking checkpoint is invalid.'
            );
      // Another project is selected, so start over from its current positions.
      if (state && state.identity !== identity) state = null;

      const client = new Client(ctx.auth);
      const ranks: Record<string, string> = {};
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      for (let page = 1; ; page++) {
        if (page > PAGE_BUDGET) {
          ctx.warn('keyword_rank_poll_truncated');
          // Keep the saved positions of keywords this poll did not reach.
          for (const [id, value] of Object.entries(state?.ranks ?? {})) ranks[id] ??= value;
          break;
        }
        const rows = getCollection(
          await client.listKeywords({ projectName, page, perPage: PER_PAGE }),
          'keywords'
        );
        for (const row of rows) {
          const resource = requireRecord(row, 'keyword');
          const attributes = getAttributes(resource);
          const value = attributes.grank ?? attributes.rank;
          if (resource.id == null) continue;
          const keywordId = String(resource.id);
          const previous = state?.ranks[keywordId];
          if (value == null) {
            // grank is null while a check is in progress (https://keyword.com/serp_api.yaml),
            // so keep the saved position to compare the finished check against.
            if (previous !== undefined) ranks[keywordId] = previous;
            continue;
          }
          ranks[keywordId] = String(value);
          if (previous === undefined || rank(Number(previous)) === rank(value)) continue;
          const eventId = `${identity}:${keywordId}:${attributes.crawled_at ?? ''}:${previous}:${value}`;
          events.push({
            idempotencyKey: eventId,
            payload: {
              eventId,
              projectName,
              keywordId,
              keyword: text(attributes.kw),
              trackedUrl: text(attributes.url),
              rankingUrl: text(attributes.rankingurl),
              region: text(attributes.region),
              previousRank: rank(Number(previous)),
              currentRank: rank(value)
            }
          });
        }
        if (rows.length < PER_PAGE) break;
      }
      return { events, updatedState: { identity, ranks } };
    }
  })
  .build();

export const keywordRankChanged = SlateTrigger.create(spec, {
  key: 'keyword_rank_changed',
  name: 'Keyword Ranking Changed',
  description: 'A tracked keyword in the selected project moves to a different position.'
})
  .triggerGroup(rankEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['projectName', 'keywordId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'keyword.rank_changed',
    id: input.eventId,
    output: input
  }))
  .build();
