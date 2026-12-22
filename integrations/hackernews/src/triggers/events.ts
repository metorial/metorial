import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { type AlgoliaHit, SearchClient } from '../lib/search-client';
import { spec } from '../spec';

const overlapSeconds = 30 * 60;
const pageSize = 1000;
const pageBudget = 5;

const selectionSchema = z.object({
  query: z.string().trim().min(1).describe('Words to watch for, such as a product name.'),
  itemType: z
    .enum(['story', 'comment', 'all'])
    .optional()
    .describe('Watch stories, comments, or both. Defaults to both.')
});
const itemSchema = z.object({
  itemId: z.string(),
  itemType: z.enum(['story', 'comment']),
  author: z.string(),
  title: z.string().nullable(),
  url: z.string().nullable(),
  text: z.string().nullable(),
  storyId: z.number().nullable(),
  parentId: z.number().nullable(),
  points: z.number().nullable(),
  createdAt: z.string(),
  discussionUrl: z.string()
});
const stateSchema = z.object({
  selection: z.string(),
  startedAt: z.number(),
  through: z.number(),
  seen: z.array(z.tuple([z.string(), z.number()]))
});

const toPayload = (hit: AlgoliaHit): z.infer<typeof itemSchema> => ({
  itemId: hit.objectID,
  itemType: hit._tags.includes('comment') ? 'comment' : 'story',
  author: hit.author,
  title: hit.title ?? hit.story_title ?? null,
  url: hit.url ?? hit.story_url ?? null,
  text: hit.comment_text ?? hit.story_text ?? null,
  storyId: hit.story_id ?? null,
  parentId: hit.parent_id ?? null,
  points: hit.points ?? null,
  createdAt: hit.created_at,
  discussionUrl: `https://news.ycombinator.com/item?id=${hit.objectID}`
});

export const keywordMatches = triggerGroup(spec, {
  key: 'keyword_matches',
  name: 'Keyword Matches',
  eventSchema: itemSchema,
  selectionSchema
})
  .routingMatchers(async () => [{ source: 'hacker-news' }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { query, itemType = 'all' } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection ?? {},
        'Enter the words to watch for on Hacker News.'
      );
      const selection = seenEntryKey(JSON.stringify([query, itemType]));
      const saved = parseWithServiceError(
        stateSchema.nullable(),
        ctx.input.state ?? null,
        'The saved Hacker News checkpoint is invalid.'
      );
      const now = Math.floor(Date.now() / 1000);
      if (!saved || saved.selection !== selection)
        return {
          events: [],
          updatedState: { selection, startedAt: now, through: now, seen: [] }
        };

      const from = Math.max(saved.startedAt, saved.through - overlapSeconds);
      const seen = new Map(saved.seen);
      const events: { payload: z.infer<typeof itemSchema>; idempotencyKey: string }[] = [];
      const client = new SearchClient();
      let to = now;
      for (let request = 1; ; request++) {
        const { hits } = await client.searchByDate({
          query,
          tags: itemType === 'all' ? '(story,comment)' : itemType,
          numericFilters: `created_at_i>${from},created_at_i<=${to}`,
          hitsPerPage: pageSize
        });
        let oldest = to;
        for (const hit of hits) {
          const at = Math.floor(Date.parse(hit.created_at) / 1000);
          if (!Number.isFinite(at))
            throw createApiServiceError('Hacker News returned an invalid creation time.');
          oldest = Math.min(oldest, at);
          if (seen.has(hit.objectID)) continue;
          seen.set(hit.objectID, at);
          events.push({ payload: toPayload(hit), idempotencyKey: hit.objectID });
        }
        if (hits.length < pageSize) break;
        if (request === pageBudget || oldest >= to) {
          ctx.warn('hackernews_poll_window_truncated');
          break;
        }
        to = oldest;
      }
      return {
        events: events.reverse(),
        updatedState: {
          selection,
          startedAt: saved.startedAt,
          through: now,
          seen: [...seen].filter(([, at]) => at >= now - overlapSeconds)
        }
      };
    }
  })
  .build();

export const itemMatched = SlateTrigger.create(spec, {
  key: 'item_matched',
  name: 'Keyword Mentioned',
  description: 'A new Hacker News story or comment matches the watched words.'
})
  .triggerGroup(keywordMatches)
  .input(itemSchema)
  .output(itemSchema)
  .eventAttributes(['itemType', 'author'])
  .matches(payload => itemSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: `${input.itemType}.matched`,
    id: input.itemId,
    output: input
  }))
  .build();
