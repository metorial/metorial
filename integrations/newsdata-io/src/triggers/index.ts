import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const PAGE_SIZE = 100;
const LATE_ARRIVAL_MS = 2 * 86_400_000;
const SEEN_LIMIT = 1000;

const selectionSchema = z.object({
  query: z
    .string()
    .min(1)
    .max(500)
    .describe('Keywords or phrases to watch for in article titles and text.'),
  language: z.string().min(2).optional().describe('Two-letter language code, such as en.')
});
const stateSchema = z.object({
  identity: z.string(),
  newest: z.number(),
  seen: z.array(z.string())
});
const articleSchema = z.object({
  url: z.string().min(1),
  publishedAt: z.string(),
  title: z.string().nullish(),
  description: z.string().nullish(),
  author: z.string().nullish(),
  urlToImage: z.string().nullish(),
  content: z.string().nullish(),
  source: z.object({ id: z.string().nullish(), name: z.string().nullish() }).nullish()
});
const eventSchema = z.object({
  eventId: z.string(),
  query: z.string(),
  url: z.string(),
  publishedAt: z.string(),
  title: z.string().nullable(),
  description: z.string().nullable(),
  author: z.string().nullable(),
  sourceName: z.string().nullable(),
  imageUrl: z.string().nullable(),
  content: z.string().nullable()
});

export const articleEvents = triggerGroup(spec, {
  key: 'article_events',
  name: 'Article Events',
  eventSchema,
  selectionSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { query, language } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection ?? {},
        'Enter a search query to watch.'
      );
      const identity = seenEntryKey(JSON.stringify([query, language ?? null]));
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved article checkpoint is invalid.'
            );
      if (state && state.identity !== identity)
        throw createApiServiceError('The saved article checkpoint belongs to another search.');

      const response = await new Client(ctx.auth).searchArticles({
        q: query,
        language,
        sortBy: 'publishedAt',
        pageSize: PAGE_SIZE,
        page: 1
      });
      const rows = parseWithServiceError(
        z.object({ articles: z.array(z.unknown()) }),
        response,
        'The news service returned an invalid article list.'
      ).articles;

      const seen = new Set(state?.seen);
      const fresh: string[] = [];
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let newest = state?.newest ?? 0;
      let known = 0;
      for (const row of rows) {
        const parsed = articleSchema.safeParse(row);
        if (!parsed.success) continue;
        const article = parsed.data;
        const publishedAt = Date.parse(article.publishedAt);
        if (!Number.isFinite(publishedAt)) continue;
        // A future-dated article must not push the late-arrival window past later news.
        newest = Math.max(newest, Math.min(publishedAt, Date.now()));
        const key = seenEntryKey(article.url);
        if (seen.has(key)) {
          known++;
          continue;
        }
        seen.add(key);
        fresh.push(key);
        // Older articles can be indexed late or move back into the first page.
        if (!state || publishedAt < state.newest - LATE_ARRIVAL_MS) continue;
        const eventId = `${identity}:${key}`;
        events.push({
          idempotencyKey: eventId,
          payload: {
            eventId,
            query,
            url: article.url,
            publishedAt: article.publishedAt,
            title: article.title ?? null,
            description: article.description ?? null,
            author: article.author ?? null,
            sourceName: article.source?.name ?? null,
            imageUrl: article.urlToImage ?? null,
            content: article.content ?? null
          }
        });
      }
      if (state && state.seen.length && !known && rows.length >= PAGE_SIZE)
        ctx.warn({
          message:
            'More matching articles were published than one check can read. Narrow the search query.',
          reason: 'newsapi_article_window_overflow'
        });
      return {
        events: events.reverse(),
        updatedState: {
          identity,
          newest,
          seen: [...fresh, ...(state?.seen ?? [])].slice(0, SEEN_LIMIT)
        }
      };
    }
  })
  .build();

export const articlePublished = SlateTrigger.create(spec, {
  key: 'article_published',
  name: 'New Article',
  description: 'A new article matching the search query is published.'
})
  .triggerGroup(articleEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['sourceName'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'article.published', id: input.eventId, output: input }))
  .build();
