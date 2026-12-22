import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { BenzingaClient, recordsFrom } from '../lib/client';
import { spec } from '../spec';
import { newsArticleSchema, normalizeNewsArticle } from '../tools/search-news';

const overlapSeconds = 600;
const maxPages = 20;
const eventSchema = newsArticleSchema.omit({ body: true, images: true });
const rowSchema = z.looseObject({ id: z.number(), created: z.string() });
const stateSchema = z.object({
  through: z.number(),
  seen: z.array(z.tuple([z.number(), z.number()]))
});

export const newsEvents = triggerGroup(spec, {
  key: 'news_events',
  name: 'News Events',
  eventSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved Benzinga news checkpoint is invalid.'
            );
      const now = Math.floor(Date.now() / 1000);
      const since = (state?.through ?? now) - overlapSeconds;
      const client = new BenzingaClient(ctx.auth);
      const seen = new Map(state?.seen);
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let newest = since;
      let complete = false;

      for (let page = 0; page < maxPages && !complete; page++) {
        const items = recordsFrom(
          await client.getNews({
            publishedSince: since,
            sort: 'created:asc',
            displayOutput: 'abstract',
            page,
            pageSize: 100
          })
        );
        for (const item of items) {
          const row = rowSchema.safeParse(item);
          if (!row.success) continue;
          const created = Math.floor(Date.parse(row.data.created) / 1000);
          if (!(created >= since)) continue;
          newest = Math.max(newest, created);
          if (seen.has(row.data.id)) continue;
          seen.set(row.data.id, created);
          if (!state) continue;
          const article = eventSchema.safeParse(normalizeNewsArticle(row.data));
          if (article.success)
            events.push({
              idempotencyKey: `benzinga:news:${row.data.id}`,
              payload: article.data
            });
        }
        complete = items.length < 100;
      }
      // Oldest first: an unread remainder is picked up from the newest article read.
      const through = complete ? now : newest;
      return {
        events,
        updatedState: {
          through,
          seen: [...seen].filter(([, at]) => at >= through - overlapSeconds)
        }
      };
    }
  })
  .build();

export const newsArticlePublished = SlateTrigger.create(spec, {
  key: 'news_article_published',
  name: 'News Article Published',
  description: 'Runs when Benzinga publishes a news article available to the API key.'
})
  .triggerGroup(newsEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['articleId', 'tickers', 'channels'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'news_article.published',
    id: String(input.articleId),
    output: input
  }))
  .build();
