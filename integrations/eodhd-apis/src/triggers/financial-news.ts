import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { EodhdClient } from '../lib/client';
import { spec } from '../spec';

const pageSize = 500;
const maxArticles = 2_000;
const selectionSchema = z
  .object({
    ticker: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .optional()
      .describe('Ticker with exchange, such as AAPL.US. Enter a ticker or a topic, not both.'),
    topic: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .optional()
      .describe(
        'Financial news topic tag, such as technology. Enter a topic or a ticker, not both.'
      )
  })
  .refine(
    value => Boolean(value.ticker) !== Boolean(value.topic),
    'Select either one ticker or one topic.'
  );
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const checkpoint = z.object({
  filter: z.string().min(1),
  seen: z.array(z.object({ id: digest, day: z.iso.date() })).max(maxArticles)
});
const article = z.object({
  date: z.iso.datetime({ offset: true }),
  title: z.string().min(1),
  link: z.url({ protocol: /^https?$/ }),
  symbols: z.array(z.string()),
  tags: z.array(z.string()).nullish(),
  sentiment: z
    .object({
      polarity: z.number().optional(),
      neg: z.number().optional(),
      neu: z.number().optional(),
      pos: z.number().optional()
    })
    .nullish()
});
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const identity = (token: string) => ({ credential: hash(token) });
const articleId = (value: z.infer<typeof article>) => hash(value.link);

export const financialNews = triggerGroup(spec, {
  key: 'financial_news',
  name: 'Financial News',
  description: 'Watch EODHD for new financial news matching a ticker or topic.',
  selectionSchema,
  eventSchema: article
})
  .polling({
    intervalSeconds: 900,
    async pollEvents({ auth, input }) {
      const { ticker, topic } = parseWithServiceError(
        selectionSchema,
        input.selection,
        'Select one EODHD ticker or topic tag.'
      );
      const filter = ticker ? `ticker:${ticker}` : `topic:${topic}`;
      const saved =
        input.state == null
          ? null
          : parseWithServiceError(
              checkpoint,
              input.state,
              'Invalid EODHD financial news checkpoint.'
            );
      if (saved && saved.filter !== filter) {
        throw createApiServiceError('The EODHD news filter changed. Enable a new watch.');
      }
      const now = Date.now();
      const to = new Date(now).toISOString().slice(0, 10);
      const from = new Date(now - 86_400_000).toISOString().slice(0, 10);
      const seen = new Map(
        (saved?.seen ?? []).filter(row => row.day >= from).map(row => [row.id, row.day])
      );
      const events: { payload: z.infer<typeof article>; idempotencyKey: string }[] = [];
      const client = new EodhdClient(auth);
      for (let offset = 0; offset <= maxArticles; offset += pageSize) {
        const page = parseWithServiceError(
          z.array(article).max(pageSize),
          await client.getNews({
            symbol: ticker,
            tag: topic,
            from,
            to,
            limit: pageSize,
            offset,
            direction: 1
          }),
          'EODHD returned an invalid financial news page.'
        );
        if (offset + page.length > maxArticles) break;
        for (const payload of page) {
          const id = articleId(payload);
          const day = payload.date.slice(0, 10);
          if (day < from || day > to) {
            throw createApiServiceError(
              'EODHD returned a news article outside the requested dates.'
            );
          }
          const previous = seen.get(id);
          if (!previous || day > previous) seen.set(id, day);
          if (!previous && saved) events.push({ payload, idempotencyKey: id });
        }
        if (seen.size > maxArticles) break;
        if (page.length < pageSize) {
          return {
            events,
            updatedState: {
              filter,
              seen: [...seen].map(([id, day]) => ({ id, day }))
            }
          };
        }
      }
      throw createApiServiceError(
        'The EODHD news window exceeds 2,000 articles. Choose a narrower topic or ticker.'
      );
    }
  })
  .routingMatchers(async ({ auth }) => [identity(auth.token)])
  .build();

export const financialNewsArticle = SlateTrigger.create(spec, {
  key: 'financial_news_article',
  name: 'Financial News Article'
})
  .triggerGroup(financialNews)
  .input(article)
  .output(article)
  .eventAttributes(['symbols', 'tags'])
  .matches(value => article.safeParse(value).success)
  .map(async ({ input }) => ({
    type: 'financial_news.article',
    id: articleId(input),
    output: input
  }))
  .build();
