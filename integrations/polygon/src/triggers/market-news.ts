import {
  assertNewPageToken,
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { PolygonClient } from '../lib/client';
import { spec } from '../spec';

const hour = 3_600_000;
const pageBudget = 4;
const id = z.string().min(1);
const tickerSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .describe('Optional case-sensitive stock ticker, e.g. AAPL.');
const selectionSchema = z.object({ ticker: tickerSchema.optional() });
const articleSchema = z.object({
  id,
  title: id,
  article_url: id,
  published_utc: z.iso.datetime({ offset: true }),
  author: z.string().optional(),
  description: z.string().nullish(),
  publisher: z.looseObject({ name: id }),
  tickers: z.array(id)
});
const pageSchema = z.object({
  status: z.literal('OK'),
  results: z.array(articleSchema).optional(),
  next_url: id.optional()
});
const stateSchema = z.object({
  ticker: id.nullable(),
  activatedAt: z.number().finite(),
  completeThrough: z.number().finite(),
  scan: z
    .object({
      from: z.number().finite(),
      through: z.number().finite(),
      cursors: z.array(id).min(1)
    })
    .nullable(),
  seen: z.array(seenEntrySchema)
});
const outputSchema = z.object({
  articleId: id,
  title: id,
  articleUrl: id,
  publishedAt: z.iso.datetime({ offset: true }),
  author: z.string().optional(),
  description: z.string().nullish(),
  publisher: z.string(),
  tickers: z.array(id)
});
const eventKey = (articleId: string) => `article:${articleId}`;
const parseCursor = (next: string) => {
  let url: URL;
  try {
    url = new URL(next);
  } catch {
    throw createApiServiceError('Massive returned a malformed news continuation.');
  }
  const cursor = url.searchParams.get('cursor');
  if (
    url.origin !== 'https://api.massive.com' ||
    url.pathname !== '/v2/reference/news' ||
    url.username ||
    url.password ||
    !cursor
  ) {
    throw createApiServiceError('Massive returned an invalid news continuation.');
  }
  return cursor;
};

export const marketNews = triggerGroup(spec, {
  key: 'market_news',
  name: 'Market News',
  description: 'Watch new stories from Massive’s stock news feed, optionally for one ticker.',
  selectionSchema,
  eventSchema: articleSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { ticker } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection ?? {},
        'Invalid stock news selection.'
      );
      const now = Date.now();
      const prior: z.infer<typeof stateSchema> =
        ctx.input.state == null
          ? {
              ticker: ticker ?? null,
              activatedAt: now,
              completeThrough: now,
              scan: null,
              seen: []
            }
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid saved stock news state.'
            );
      if (prior.ticker !== (ticker ?? null)) {
        throw createApiServiceError('Saved stock news state belongs to another ticker.');
      }
      if (ctx.input.state == null) return { events: [], updatedState: prior };
      const through = prior.scan?.through ?? Math.max(prior.completeThrough, now);
      const from =
        prior.scan?.from ??
        Math.max(prior.activatedAt, prior.completeThrough - 6 * hour, through - 48 * hour);
      const seen = new Map(prior.seen.map(entry => [entry.key, entry]));
      const cursors = new Set(prior.scan?.cursors);
      let cursor = prior.scan?.cursors.at(-1);
      const client = new PolygonClient(ctx.auth.token);
      const events: { payload: z.infer<typeof articleSchema>; idempotencyKey: string }[] = [];
      for (let pageNumber = 0; pageNumber < pageBudget; pageNumber++) {
        const page = parseWithServiceError(
          pageSchema,
          await client.getNews(
            cursor
              ? { cursor }
              : {
                  ticker,
                  limit: 1_000,
                  order: 'asc',
                  sort: 'published_utc',
                  publishedUtcGte: new Date(from).toISOString(),
                  publishedUtcLte: new Date(through).toISOString()
                }
          ),
          'Invalid Massive stock news response.'
        );
        for (const article of page.results ?? []) {
          const at = Date.parse(article.published_utc);
          if (at < from || at > through || (ticker && !article.tickers.includes(ticker)))
            continue;
          const idempotencyKey = eventKey(article.id);
          const key = seenEntryKey(idempotencyKey);
          if (!seen.has(key)) events.push({ payload: article, idempotencyKey });
          seen.set(key, { key, at });
        }
        cursor = page.next_url ? parseCursor(page.next_url) : undefined;
        if (!cursor) break;
        assertNewPageToken(cursors, cursor, () =>
          createApiServiceError('Massive repeated a stock news cursor.')
        );
      }
      if (cursor) ctx.warn('polygon_news_poll_continuation');
      return {
        events,
        updatedState: {
          ...prior,
          completeThrough: cursor ? prior.completeThrough : through,
          scan: cursor ? { from, through, cursors: [...cursors] } : null,
          seen: [...seen.values()].filter(
            entry => entry.at >= (cursor ? from : through - 6 * hour)
          )
        }
      };
    }
  })
  .routingMatchers(async ({ auth }) => [{ account: seenEntryKey(auth.token) }])
  .build();

export const newsArticlePublished = SlateTrigger.create(spec, {
  key: 'news_article_published',
  name: 'News Article Published'
})
  .triggerGroup(marketNews)
  .input(articleSchema)
  .output(outputSchema)
  .eventAttributes(['articleId', 'tickers'])
  .matches(value => articleSchema.safeParse(value).success)
  .map(async ({ input }) => ({
    type: 'news.article_published',
    id: eventKey(input.id),
    output: {
      articleId: input.id,
      title: input.title,
      articleUrl: input.article_url,
      publishedAt: input.published_utc,
      author: input.author,
      description: input.description,
      publisher: input.publisher.name,
      tickers: input.tickers
    }
  }))
  .build();
