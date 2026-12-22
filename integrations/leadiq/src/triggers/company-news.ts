import { createHash } from 'node:crypto';
import { createApiServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const domain = z
  .string()
  .max(253)
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i);
const selectionSchema = z.object({
  domain: domain.describe('Company domain, such as gong.io.')
});
const id = z.string().min(1).max(256);
const eventTime = z
  .string()
  .refine(value => Number.isFinite(Date.parse(value.replace(/\[[^\]]+\]$/, ''))));
const newsSchema = z.object({
  id,
  category: z.string().nullish(),
  eventAt: eventTime.nullish(),
  foundAt: eventTime.nullish(),
  summary: z.string().nullish(),
  headline: z.string().nullish(),
  article: z.object({ title: z.string().nullish(), url: z.string().nullish() }).nullish(),
  companies: z.array(
    z.object({
      role: z.string().nullish(),
      name: z.string().nullish(),
      domain: z.string().nullish()
    })
  )
});
const searchSchema = z.object({
  results: z.array(
    z.object({
      id,
      domain: z.string().nullish(),
      news: z
        .object({
          events: z
            .object({ events: z.array(newsSchema), after: z.string().min(1).nullish() })
            .nullish()
        })
        .nullable()
    })
  )
});
const outputSchema = z.object({
  companyId: id,
  companyDomain: domain,
  category: z.string().nullish(),
  news: newsSchema
});
const checkpointSchema = z.object({
  watch: z.string(),
  companyId: id,
  // The watch can be active with a known company before a feed snapshot exists.
  seen: z.array(z.object({ id, at: z.number().finite() })).optional()
});
const scanMs = 60 * 86400 * 1000;
const timestamp = (value: string) => Date.parse(value.replace(/\[[^\]]+\]$/, ''));
const fingerprint = (value: string) => createHash('sha256').update(value).digest('hex');
const eventId = (event: z.infer<typeof outputSchema>) => `${event.companyId}:${event.news.id}`;

export const companyNewsEvents = triggerGroup(spec, {
  key: 'company_news',
  name: 'Company News',
  description: 'Watch LeadIQ for newly reported news about a selected company.',
  selectionSchema,
  eventSchema: outputSchema
})
  .routingMatchers(async ({ auth }) => [{ credentialFingerprint: fingerprint(auth.token) }])
  .polling({
    intervalSeconds: 86400,
    pollEvents: async ({ auth, input }) => {
      const selected = selectionSchema.safeParse(input.selection);
      if (!selected.success)
        throw createApiServiceError('Select a company by its domain, such as gong.io.');
      const companyDomain = selected.data.domain.toLowerCase();
      const watch = companyDomain;
      const parsed = checkpointSchema.safeParse(input.state);
      if (input.state != null && (!parsed.success || parsed.data.watch !== watch))
        throw createApiServiceError(
          'The LeadIQ news checkpoint does not match the selected company.'
        );
      const prior = parsed.data;
      const now = Date.now();
      const start = now - scanMs;
      const client = new Client(auth);
      const seen = new Map(
        prior?.seen?.filter(({ at }) => at >= start).map(({ id, at }) => [id, at])
      );
      const received = new Map<string, { at: number; news: z.infer<typeof newsSchema> }>();
      const cursors = new Set<string>();
      const from = new Date(start).toISOString();
      const to = new Date(now).toISOString();
      let companyId = prior?.companyId;
      let after: string | undefined;
      do {
        const page = searchSchema.safeParse(
          await client.listCompanyNews(companyDomain, from, to, after)
        );
        if (!page.success)
          throw createApiServiceError('LeadIQ returned an invalid company news page.');
        const matches = page.data.results.filter(
          result => result.domain?.toLowerCase() === companyDomain
        );
        const company = matches.length === 1 ? matches[0] : undefined;
        if (!company || (companyId && companyId !== company.id))
          throw createApiServiceError(
            'LeadIQ did not return a unique company matching the watched domain.'
          );
        companyId = company.id;
        // A first-page news:null can mean there is no news. Activate after
        // verifying the company, but do not replace a snapshot or commit a partial page.
        if (company.news === null && !after && !prior)
          return { events: [], updatedState: { watch, companyId } };
        const feed = company.news?.events;
        if (!feed) return { events: [] };
        for (const article of feed.events) {
          const date = article.eventAt ?? article.foundAt;
          if (!date) continue;
          const at = timestamp(date);
          if (at < start || at > now) continue;
          received.set(article.id, { at, news: article });
        }
        after = feed.after ?? undefined;
        if (after && cursors.has(after))
          throw createApiServiceError('LeadIQ company news pagination did not complete.');
        if (after) cursors.add(after);
        // Events arrive newest first, so the page cap only leaves the oldest ones unread.
      } while (after && cursors.size < 10);
      if (!companyId) throw createApiServiceError('LeadIQ returned no company ID.');
      const events: { payload: z.infer<typeof outputSchema>; idempotencyKey: string }[] = [];
      for (const { at, news } of received.values()) {
        if (prior && !seen.has(news.id)) {
          const payload = { companyId, companyDomain, category: news.category, news };
          events.push({ payload, idempotencyKey: eventId(payload) });
        }
        seen.set(news.id, at);
      }
      const newest = [...seen].sort((a, b) => b[1] - a[1]).slice(0, 2000);
      return {
        events,
        updatedState: { watch, companyId, seen: newest.map(([id, at]) => ({ id, at })) }
      };
    }
  })
  .build();

export const companyNewsReported = SlateTrigger.create(spec, {
  key: 'company_news_reported',
  name: 'Company News Reported',
  description: 'A new event appeared in the watched company’s LeadIQ news feed.'
})
  .triggerGroup(companyNewsEvents)
  .input(outputSchema)
  .output(outputSchema)
  .eventAttributes(['companyId', 'companyDomain', 'category'])
  .matches(payload => outputSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'company.news.reported',
    id: eventId(input),
    output: input
  }))
  .build();
