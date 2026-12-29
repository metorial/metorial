import {
  allOf,
  assertNewPageToken,
  getApiErrorResponseWithBody,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from '@slates/provider';
import { z } from 'zod';
import { Client } from '../lib/client';
import { facebookServiceError } from '../lib/errors';
import { spec } from '../spec';

const GROUP_LIMIT = 100;
const REQUEST_LIMIT = 300;
const STALE_RUN_LIMIT = 100;
const SEEN_LIMIT = 2_500;
const OVERLAP_SECONDS = 60 * 60;
const SCAN_SECONDS = 24 * 60 * 60;
const fields = 'id,created_time,message,permalink_url';
const pageIdSchema = z.string().regex(/^\d{1,32}$/);
const postIdSchema = z.string().min(1).max(128);
const secondSchema = z.number().int().nonnegative();
const outputSchema = z.object({
  pageId: pageIdSchema,
  pageName: z.string(),
  postId: postIdSchema,
  publishedAt: z.iso.datetime(),
  message: z.string().optional(),
  permalink: z.url().optional()
});
const eventSchema = outputSchema.extend({ type: z.literal('page.post.published') });
type Event = z.infer<typeof eventSchema>;
const postSchema = z.object({
  id: postIdSchema,
  created_time: z
    .string()
    .refine(value => /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value))),
  message: z.string().nullish(),
  permalink_url: z.url().nullish()
});
const pageSchema = z.object({
  id: pageIdSchema,
  name: z.string(),
  access_token: z.string().min(1).optional()
});
const pagingSchema = z
  .object({
    next: z.string().min(1).optional(),
    cursors: z.object({ after: z.string().min(1).optional() }).optional()
  })
  .optional();
const stateSchema = z.strictObject({
  version: z.literal(1),
  activatedAt: secondSchema,
  checkpoint: secondSchema,
  pages: z.array(z.object({ id: pageIdSchema, activatedAt: secondSchema })).max(GROUP_LIMIT),
  seen: z.array(seenEntrySchema).max(SEEN_LIMIT)
});

const eventId = ({ pageId, postId }: Pick<Event, 'pageId' | 'postId'>) =>
  `${pageId}:${postId}`;
const matcher = (pageId: string) => ({ pageId });
const failed = (message: string) =>
  facebookServiceError(`${message} No Page post checkpoint was advanced.`);

function nextPage(paging: z.infer<typeof pagingSchema>, currentUntil?: number) {
  if (!paging?.next) return;
  const parsed = z.url().safeParse(paging.next);
  if (!parsed.success) throw failed('Facebook returned an invalid pagination link.');
  const url = new URL(parsed.data);
  if (url.origin !== 'https://graph.facebook.com' || url.username || url.password) {
    throw failed('Facebook returned an invalid pagination link.');
  }
  // Only reuse pagination parameters. Never follow a provider URL containing a token.
  const after = url.searchParams.get('after');
  if (after) return { after, until: currentUntil };
  const until = url.searchParams.get('until');
  if (until && currentUntil !== undefined && Number(until) !== currentUntil) {
    if (/^\d+$/.test(until) && Number(until) < currentUntil) return { until: Number(until) };
    throw failed('Facebook returned a pagination link with an invalid time boundary.');
  }
  if (paging.cursors?.after) return { after: paging.cursors.after, until: currentUntil };
  throw failed('Facebook returned a pagination link without a valid continuation.');
}

async function* readPages<T>(
  itemSchema: z.ZodType<T>,
  fetch: (after?: string, until?: number) => Promise<unknown>,
  budget: { requests: number },
  until?: number
) {
  const schema = z.object({ data: z.array(itemSchema).max(100), paging: pagingSchema });
  const tokens = new Set<string>();
  let after: string | undefined;
  for (;;) {
    if (++budget.requests > REQUEST_LIMIT) {
      throw failed(`Facebook Page post polling exceeded ${REQUEST_LIMIT} listing requests.`);
    }
    const result = schema.safeParse(await fetch(after, until));
    if (!result.success) throw failed('Facebook returned an invalid Page or post listing.');
    yield* result.data.data;
    const next = nextPage(result.data.paging, until);
    if (!next) return;
    assertNewPageToken(tokens, JSON.stringify(next), () =>
      failed('Facebook repeated a pagination continuation.')
    );
    ({ after, until } = next);
  }
}

async function managedPages(client: Client, budget: { requests: number }) {
  const pages = new Map<string, { id: string; name: string; accessToken: string }>();
  for await (const page of readPages(
    pageSchema,
    after => client.getMyPagesPage({ fields: 'id,name,access_token', after, limit: 100 }),
    budget
  )) {
    if (!page.access_token) continue;
    pages.set(page.id, { id: page.id, name: page.name, accessToken: page.access_token });
  }
  return pages;
}

export const pagePostEvents = triggerGroup(spec, {
  key: 'page_post_events',
  name: 'Facebook Page Post Events',
  description: 'Checks Pages authorized by the connection for newly published posts.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { token } = ctx.auth;
      const { apiVersion } = ctx.config;
      const budget = { requests: 0 };
      const now = Math.floor(Date.now() / 1000);
      const previous = stateSchema.nullable().safeParse(ctx.input.state);
      if (!previous.success)
        throw failed('The saved Facebook Page post checkpoint is invalid.');
      const prior = previous.data;
      if (
        prior &&
        (prior.activatedAt > prior.checkpoint ||
          prior.checkpoint > now ||
          prior.seen.some(
            entry => entry.at <= prior.activatedAt || entry.at >= prior.checkpoint
          ) ||
          new Set(prior.pages.map(page => page.id)).size !== prior.pages.length ||
          prior.pages.some(
            page => page.activatedAt < prior.activatedAt || page.activatedAt > prior.checkpoint
          ))
      ) {
        throw failed(
          'The saved Facebook Page post checkpoint contains inconsistent timestamps.'
        );
      }

      const managed = await managedPages(new Client({ token, apiVersion }), budget);
      const cutoff = prior
        ? Math.max(prior.activatedAt, prior.checkpoint - OVERLAP_SECONDS)
        : now;
      const until = prior ? Math.min(now, prior.checkpoint + SCAN_SECONDS) : now;
      // Do not enroll new Pages against an older catch-up window.
      const previousPages = new Map(prior?.pages.map(page => [page.id, page.activatedAt]));
      if (managed.size > GROUP_LIMIT) ctx.warn('facebook_page_post_page_limit');
      // Keep watching the same Pages when the connection manages more than the limit.
      const watched = [
        ...[...previousPages.keys()].filter(id => managed.has(id)),
        ...[...managed.keys()].filter(id => !previousPages.has(id))
      ].slice(0, GROUP_LIMIT);
      const pages = watched
        .filter(id => until === now || previousPages.has(id))
        .map(id => ({ id, activatedAt: previousPages.get(id) ?? now }));
      const events: { payload: Event; idempotencyKey: string }[] = [];
      const seen = new Map(prior?.seen.map(entry => [entry.key, entry]));
      if (prior && until > cutoff) {
        for (const { id, activatedAt } of prior.pages) {
          const page = managed.get(id);
          if (!page) continue;
          const since = Math.max(cutoff, activatedAt);
          const client = new Client({ token: page.accessToken, apiVersion });
          // since/until are not listed for this edge, so also filter and stop here.
          let stale = 0;
          for await (const post of readPages(
            postSchema,
            (after, end = until) =>
              client
                .getPublishedPagePosts(id, {
                  fields,
                  limit: 100,
                  after,
                  since: Math.max(0, since - 1),
                  until: end
                })
                .catch(error => {
                  // Skip unreadable Pages. Throttling still fails the poll.
                  // https://developers.facebook.com/docs/graph-api/guides/error-handling
                  const body = getApiErrorResponseWithBody(error?.parent)?.data as
                    | { error?: { code?: number } }
                    | undefined;
                  const code = Number(body?.error?.code);
                  if (code !== 10 && !(code >= 200 && code <= 299)) throw error;
                  ctx.warn('facebook_page_post_access_denied');
                  return { data: [] };
                }),
            budget,
            until
          )) {
            const at = Date.parse(post.created_time) / 1000;
            if (at < since) {
              if (++stale >= STALE_RUN_LIMIT) break;
              continue;
            }
            stale = 0;
            if (at <= activatedAt || at >= until) continue;
            const idempotencyKey = eventId({ pageId: id, postId: post.id });
            const key = seenEntryKey(idempotencyKey);
            if (seen.has(key)) continue;
            seen.set(key, { key, at });
            events.push({
              idempotencyKey,
              payload: {
                type: 'page.post.published',
                pageId: id,
                pageName: page.name,
                postId: post.id,
                publishedAt: new Date(at * 1000).toISOString(),
                message: post.message ?? undefined,
                permalink: post.permalink_url ?? undefined
              }
            });
          }
        }
      }
      return {
        events,
        updatedState: {
          version: 1,
          activatedAt: prior?.activatedAt ?? now,
          checkpoint: until,
          pages,
          seen: pruneSeenEntries(seen.values(), {
            cutoff: until - OVERLAP_SECONDS,
            maxEntries: SEEN_LIMIT,
            onOverflow: () => {
              throw failed(`Facebook returned more than ${SEEN_LIMIT} recent posts.`);
            }
          })
        }
      };
    }
  })
  .routingMatchers(async ctx =>
    [
      ...(
        await managedPages(
          new Client({ token: ctx.auth.token, apiVersion: ctx.config.apiVersion }),
          {
            requests: 0
          }
        )
      ).keys()
    ].map(matcher)
  )
  .build();

export const newPagePost = SlateTrigger.create(spec, {
  key: 'new_page_post',
  name: 'New Page Post',
  description: 'Runs when a new published post becomes visible on an authorized Facebook Page.'
})
  .triggerGroup(pagePostEvents)
  .scopes(allOf('pages_show_list', 'pages_read_engagement', 'pages_read_user_content'))
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['pageId', 'postId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ctx => {
    const { type, ...output } = ctx.input;
    const client = new Client({ token: ctx.auth.token, apiVersion: ctx.config.apiVersion });
    const page = await client.getPage(output.pageId, 'id,access_token');
    if (page.id !== output.pageId || !page.access_token) {
      throw facebookServiceError(
        'This Facebook Page is not authorized by the current connection.'
      );
    }
    return { type, id: eventId(output), output };
  })
  .build();
