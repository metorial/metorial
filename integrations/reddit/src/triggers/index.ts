import {
  allOf,
  assertNewPageToken,
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntrySchema,
  triggerGroup
} from '@slates/provider';
import { z } from 'zod';
import { RedditClient } from '../lib/client';
import { redditServiceError } from '../lib/errors';
import { spec } from '../spec';

const PAGE_SIZE = 100;
const MAX_PAGES = 10;
const MAX_SEEN = 2000;
const OVERLAP_SECONDS = 30 * 60;

const subredditName = z.string().regex(/^[A-Za-z0-9_]{1,21}$/);
const postId = z.string().regex(/^t3_[0-9a-z]{1,20}$/);
const subredditId = z.string().regex(/^t5_[0-9a-z]{1,20}$/);
const accountId = z.string().regex(/^[0-9a-z]{1,20}$/);
const timestamp = z.number().int().min(0).max(253402300799);
const selectionSchema = z.object({
  subreddit: subredditName.describe('Single subreddit name without r/, for example gardening.')
});
const outputSchema = z.object({
  postId,
  subredditId,
  subredditName,
  createdAt: z.iso.datetime()
});
const eventSchema = outputSchema.extend({ type: z.literal('post.created') });
const postSchema = z.object({
  kind: z.literal('t3'),
  data: z.object({
    name: postId,
    subreddit: subredditName,
    subreddit_id: subredditId,
    created_utc: timestamp
  })
});
const pageSchema = z.object({
  kind: z.literal('Listing'),
  data: z.object({
    children: z.array(postSchema).max(PAGE_SIZE),
    after: postId.nullable()
  })
});
const stateSchema = z.object({
  version: z.literal(1),
  accountId,
  subredditId,
  subreddit: subredditName,
  activatedAt: timestamp,
  checkpoint: timestamp,
  seen: z.array(seenEntrySchema).max(MAX_SEEN)
});

async function getAccountId(client: RedditClient) {
  return parseWithServiceError(
    z.object({ id: accountId }),
    await client.getMe(),
    'Reddit did not return the connected account ID.'
  ).id;
}

export const subredditPosts = triggerGroup(spec, {
  key: 'subreddit_posts',
  name: 'New Subreddit Posts',
  description:
    'Checks one subreddit for newly submitted posts visible to the connected account.',
  selectionSchema,
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { subreddit: selected } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select one subreddit by name, without the r/ prefix.'
      );
      const subreddit = selected.toLowerCase();
      const client = new RedditClient(ctx.auth.token);
      const owner = await getAccountId(client);
      const now = Math.floor(Date.now() / 1000);
      if (ctx.input.state == null) {
        const community = parseWithServiceError(
          z.object({ name: subredditId, display_name: subredditName }),
          await client.getSubredditAbout(subreddit),
          'Reddit did not return the selected subreddit.'
        );
        if (community.display_name.toLowerCase() !== subreddit) {
          throw redditServiceError(
            'Reddit returned a different subreddit than the one selected.'
          );
        }
        return {
          events: [],
          updatedState: {
            version: 1,
            accountId: owner,
            subredditId: community.name,
            subreddit,
            activatedAt: now,
            checkpoint: now,
            seen: []
          }
        };
      }

      const state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'The saved subreddit post checkpoint is invalid. Reset the callback to start a new baseline.'
      );
      if (state.accountId !== owner || state.subreddit !== subreddit) {
        throw redditServiceError(
          'The saved post checkpoint belongs to a different Reddit account or subreddit.'
        );
      }
      if (state.activatedAt > state.checkpoint || state.checkpoint > now) {
        throw redditServiceError(
          'The saved subreddit post checkpoint has inconsistent timestamps.'
        );
      }
      const from = Math.max(state.activatedAt + 1, state.checkpoint - OVERLAP_SECONDS);
      if (now < from) return { events: [] };
      const seen = new Map(
        state.seen.filter(entry => entry.at >= from).map(e => [e.key, e.at])
      );
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      const cursors = new Set<string>();
      let after: string | undefined;
      let count = 0;

      for (let pageIndex = 0; pageIndex < MAX_PAGES; pageIndex++) {
        const page = parseWithServiceError(
          pageSchema,
          await client.getSubredditPosts(subreddit, 'new', {
            limit: PAGE_SIZE,
            after,
            count
          }),
          'Reddit returned an invalid new-post listing. The checkpoint was not advanced.'
        ).data;
        count += page.children.length;
        for (const { data: post } of page.children) {
          if (
            post.subreddit_id !== state.subredditId ||
            post.subreddit.toLowerCase() !== subreddit
          ) {
            throw redditServiceError(
              'Reddit returned a post from a different subreddit. The checkpoint was not advanced.'
            );
          }
          if (post.created_utc < from || post.created_utc > now || seen.has(post.name))
            continue;
          seen.set(post.name, post.created_utc);
          events.push({
            idempotencyKey: post.name,
            payload: {
              type: 'post.created',
              postId: post.name,
              subredditId: post.subreddit_id,
              subredditName: post.subreddit,
              createdAt: new Date(post.created_utc * 1000).toISOString()
            }
          });
        }

        // /new is newest-first. Don't stop at an empty page with a continuation.
        const reachedBoundary =
          page.children.length > 0 &&
          page.children.every(({ data }) => data.created_utc < from);
        if (reachedBoundary || !page.after) {
          if (!reachedBoundary && pageIndex === MAX_PAGES - 1) {
            ctx.warn({
              reason: 'reddit_subreddit_listing_limit',
              message: 'The new-post listing may have dropped older posts from this window.'
            });
          }
          return {
            events: events.sort((a, b) =>
              a.payload.createdAt.localeCompare(b.payload.createdAt)
            ),
            updatedState: {
              ...state,
              checkpoint: now,
              seen: pruneSeenEntries(
                [...seen].map(([key, at]) => ({ key, at })),
                {
                  cutoff: Math.max(state.activatedAt + 1, now - OVERLAP_SECONDS),
                  maxEntries: MAX_SEEN,
                  onOverflow: () => {
                    throw redditServiceError(
                      'Too many recent posts to save the subreddit checkpoint.'
                    );
                  }
                }
              )
            }
          };
        }
        assertNewPageToken(cursors, page.after, () =>
          redditServiceError(
            'Reddit repeated a listing cursor. The checkpoint was not advanced.'
          )
        );
        after = page.after;
      }
      throw redditServiceError('Reddit did not finish the new-post window in 10 pages.');
    }
  })
  .routingMatchers(async ctx => [
    { accountId: await getAccountId(new RedditClient(ctx.auth.token)) }
  ])
  .build();

export const newSubredditPost = SlateTrigger.create(spec, {
  key: 'new_subreddit_post',
  name: 'New Subreddit Post',
  description: 'Runs when a new post appears in the selected subreddit’s newest-post listing.'
})
  .triggerGroup(subredditPosts)
  .scopes(allOf('identity', 'read'))
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['postId', 'subredditId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { type, ...output } }) => ({ type, id: output.postId, output }))
  .build();
