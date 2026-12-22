import { parseWithServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

let overlap = 10 * 60_000;
let pageSize = 1000;
let maxPages = 5;
let outputSchema = z.object({
  url: z.string(),
  title: z.string(),
  notes: z.string(),
  tags: z.string(),
  hash: z.string(),
  createdAt: z.string(),
  shared: z.string(),
  toRead: z.string()
});
let stateSchema = z.object({
  since: z.number(),
  seen: z.array(z.tuple([z.string(), z.number()]))
});

let stamp = (time: number) => new Date(time).toISOString().replace(/\.\d{3}Z$/, 'Z');

export let bookmarkEvents = triggerGroup(spec, {
  key: 'bookmarks',
  name: 'Bookmarks',
  description: 'Watch for newly saved bookmarks.',
  eventSchema: outputSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved Linkhut checkpoint is invalid.'
            );
      let started = Date.now();
      let from = (state?.since ?? started) - overlap;
      let client = new Client(ctx.auth);
      let seen = new Map(state?.seen);
      let events: { payload: z.infer<typeof outputSchema>; idempotencyKey: string }[] = [];

      for (let page = 0; page < maxPages; page++) {
        let { posts } = await client.getAllBookmarks({
          fromdt: stamp(from),
          start: page * pageSize,
          results: pageSize
        });
        for (let post of posts) {
          let time = Date.parse(post.time) || started;
          let id = `${post.hash}:${post.time}`;
          if (seen.has(id)) continue;
          seen.set(id, time);
          if (!state) continue;
          events.push({
            idempotencyKey: id,
            payload: {
              url: post.href,
              title: post.description,
              notes: post.extended,
              tags: post.tag,
              hash: post.hash,
              createdAt: post.time,
              shared: post.shared,
              toRead: post.toread
            }
          });
        }
        if (posts.length < pageSize) break;
        if (page === maxPages - 1)
          ctx.warn('linkhut_bookmarks_truncated: older new bookmarks were skipped.');
      }

      return {
        events: events.reverse(),
        updatedState: {
          since: started,
          seen: [...seen].filter(([, time]) => time >= Date.parse(stamp(started - overlap)))
        }
      };
    }
  })
  .routingMatchers(async () => [{ source: 'linkhut_bookmarks' }])
  .build();

export let bookmarkAdded = SlateTrigger.create(spec, {
  key: 'bookmark_added',
  name: 'Bookmark Added'
})
  .triggerGroup(bookmarkEvents)
  .input(outputSchema)
  .output(outputSchema)
  .eventAttributes(['url', 'tags'])
  .matches(payload => outputSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'bookmark.added',
    id: `${input.hash}:${input.createdAt}`,
    output: input
  }))
  .build();
