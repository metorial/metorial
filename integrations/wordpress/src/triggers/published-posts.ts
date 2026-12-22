import { getUpstreamErrorStatus, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { wordpressServiceError } from '../lib/errors';
import { createClient } from '../lib/helpers';
import { spec } from '../spec';
import { pollWindow } from './window';

const eventSchema = z.object({
  site: z.string(),
  postId: z.string(),
  title: z.string(),
  url: z.string().optional(),
  slug: z.string().optional(),
  publishedAt: z.string()
});
const text = z.string().optional().catch(undefined);
const row = z.looseObject({
  id: z.number().optional(),
  ID: z.number().optional(),
  title: z
    .union([z.string(), z.object({ rendered: z.string() })])
    .optional()
    .catch(undefined),
  link: text,
  URL: text,
  slug: text,
  date: text,
  date_gmt: text
});

export const publishedPosts = triggerGroup(spec, {
  key: 'published_posts',
  name: 'Published Posts',
  description: 'Watch for posts published anywhere on the connected site.',
  eventSchema
})
  .routingMatchers(async ({ auth }) => [
    { site: (auth.authMethod === 'oauth' ? auth.blogId : auth.siteUrl) ?? '' }
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const site = ctx.auth.authMethod === 'oauth' ? ctx.auth.blogId : ctx.auth.siteUrl;
      if (!site)
        throw wordpressServiceError('Reconnect to the WordPress site you want to watch.');
      const client = createClient(ctx.auth);
      return pollWindow({
        state: ctx.input.state,
        scope: seenEntryKey(site),
        overlap: 24 * 60 * 60_000,
        pages: 20,
        read: async ({ from, cursor }) => {
          const page = Number(cursor ?? 1);
          let posts: unknown;
          try {
            posts = await client.listPosts({
              status: 'publish',
              orderBy: 'date',
              order: 'desc',
              perPage: 100,
              page
            });
          } catch (error) {
            // WordPress answers 400 for a page past the last one.
            if (page > 1 && getUpstreamErrorStatus(error) === 400) return { rows: [] };
            throw error;
          }
          if (!Array.isArray(posts))
            throw wordpressServiceError('WordPress returned an invalid post list.');
          const rows = posts.flatMap(value => {
            const post = row.safeParse(value);
            if (!post.success) return [];
            const { data } = post;
            const id = data.id ?? data.ID;
            const at = Date.parse(
              data.date_gmt ? `${data.date_gmt}Z` : data.ID ? (data.date ?? '') : ''
            );
            if (!id || !Number.isFinite(at)) return [];
            const title = typeof data.title === 'string' ? data.title : data.title?.rendered;
            return [
              {
                key: `${seenEntryKey(site)}:post.published:${id}`,
                at,
                payload: {
                  site,
                  postId: String(id),
                  title: title ?? '',
                  url: data.link ?? data.URL,
                  slug: data.slug,
                  publishedAt: new Date(at).toISOString()
                }
              }
            ];
          });
          const more = posts.length === 100 && rows.some(entry => entry.at >= from);
          return { rows, next: more ? String(page + 1) : undefined };
        }
      });
    }
  })
  .build();

export const postPublished = SlateTrigger.create(spec, {
  key: 'post_published',
  name: 'Post Published',
  description: 'A post was published on the site.'
})
  .triggerGroup(publishedPosts)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['postId'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ({ input }) => ({
    type: 'post.published',
    id: `${input.site}:post.published:${input.postId}`,
    output: input
  }))
  .build();
