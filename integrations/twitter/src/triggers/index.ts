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
import { TwitterClient } from '../lib/client';
import { twitterServiceError } from '../lib/errors';
import { spec } from '../spec';

const MAX_PAGES = 8;
const MAX_SEEN = 1600;
const OVERLAP_MS = 15 * 60 * 1000;
const INDEXING_DELAY_MS = 2 * 60 * 1000;
const xId = z.string().regex(/^[0-9]{1,19}$/);
const postSchema = z.object({
  id: xId,
  author_id: xId.optional(),
  conversation_id: xId.optional(),
  created_at: z.iso.datetime(),
  edit_history_tweet_ids: z.array(xId).optional(),
  edit_history_post_ids: z.array(xId).optional()
});
const pageSchema = z.object({
  data: z.array(postSchema).max(100).default([]),
  errors: z.array(z.unknown()).optional(),
  meta: z.object({
    result_count: z.number().int().min(0),
    next_token: z.string().min(1).optional()
  })
});
const stateSchema = z.object({
  version: z.literal(1),
  userId: xId,
  activatedAt: z.number().int().nonnegative(),
  checkpoint: z.number().int().nonnegative(),
  seen: z.array(seenEntrySchema).max(MAX_SEEN)
});
const outputSchema = z.object({
  postId: xId,
  originalPostId: xId,
  mentionedUserId: xId,
  authorId: xId.optional(),
  conversationId: xId.optional(),
  createdAt: z.iso.datetime(),
  postUrl: z.url()
});
const eventSchema = outputSchema.extend({ type: z.literal('mention.created') });
const eventId = (userId: string, postId: string) => `${userId}:${postId}`;

async function getAccountId(client: TwitterClient) {
  // /users/me requires user context; an app-only bearer token cannot choose a recipient.
  return parseWithServiceError(
    z.object({ data: z.object({ id: xId }) }),
    await client.getMe(),
    'Connect an X account with OAuth 2.0 to receive its mentions.'
  ).data.id;
}

export const mentionsTimeline = triggerGroup(spec, {
  key: 'mentions_timeline',
  name: 'X Mentions Timeline',
  description: 'Checks the connected X account’s mentions timeline for new posts.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const client = new TwitterClient(ctx.auth.token);
      const userId = await getAccountId(client);
      const now = Math.floor(Date.now() / 1000) * 1000;
      if (ctx.input.state == null) {
        return {
          events: [],
          updatedState: { version: 1, userId, activatedAt: now, checkpoint: now, seen: [] }
        };
      }

      const state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'The saved X mentions checkpoint is invalid. Reset the callback to start a new baseline.'
      );
      if (state.userId !== userId) {
        throw twitterServiceError(
          'The saved mentions checkpoint belongs to a different X account.'
        );
      }
      if (state.activatedAt > state.checkpoint || state.checkpoint > now) {
        throw twitterServiceError(
          'The saved X mentions checkpoint has inconsistent timestamps.'
        );
      }
      const from = Math.max(state.activatedAt, state.checkpoint - OVERLAP_MS);
      const to = now - INDEXING_DELAY_MS;
      if (to <= state.checkpoint) return { events: [] };
      const startTime = new Date(from).toISOString();
      const endTime = new Date(to).toISOString();
      const seen = new Map(
        state.seen.filter(entry => entry.at >= from).map(e => [e.key, e.at])
      );
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      const cursors = new Set<string>();
      let paginationToken: string | undefined;
      let total = 0;

      for (let pageIndex = 0; pageIndex < MAX_PAGES; pageIndex++) {
        const page = parseWithServiceError(
          pageSchema,
          await client.listMentionPosts(userId, { startTime, endTime, paginationToken }),
          'X returned an invalid mentions page. The checkpoint was not advanced.'
        );
        if (page.errors?.length || page.meta.result_count !== page.data.length) {
          throw twitterServiceError(
            'X returned an incomplete mentions page. The checkpoint was not advanced.'
          );
        }
        total += page.data.length;
        for (const post of page.data) {
          const createdAt = Date.parse(post.created_at);
          if (createdAt <= state.activatedAt || createdAt < from || createdAt >= to) continue;
          const originalPostId =
            post.edit_history_tweet_ids?.[0] ?? post.edit_history_post_ids?.[0] ?? post.id;
          const previousObservation = seen.get(originalPostId);
          if (previousObservation !== undefined) {
            seen.set(originalPostId, Math.max(previousObservation, createdAt));
            continue;
          }
          seen.set(originalPostId, createdAt);
          events.push({
            idempotencyKey: eventId(userId, originalPostId),
            payload: {
              type: 'mention.created',
              postId: post.id,
              originalPostId,
              mentionedUserId: userId,
              authorId: post.author_id,
              conversationId: post.conversation_id,
              createdAt: post.created_at,
              postUrl: `https://x.com/i/status/${post.id}`
            }
          });
        }
        paginationToken = page.meta.next_token;
        if (!paginationToken) {
          if (total >= 800) {
            ctx.warn({
              reason: 'twitter_mentions_timeline_limit',
              message:
                'X returns at most 800 mentions; older posts may be missing from this check.'
            });
          }
          return {
            events: events.sort(
              (a, b) => Date.parse(a.payload.createdAt) - Date.parse(b.payload.createdAt)
            ),
            updatedState: {
              ...state,
              checkpoint: to,
              seen: pruneSeenEntries(
                [...seen].map(([key, at]) => ({ key, at })),
                {
                  cutoff: Math.max(state.activatedAt, to - OVERLAP_MS),
                  maxEntries: MAX_SEEN,
                  onOverflow: () => {
                    throw twitterServiceError(
                      'Too many recent mentions to save the X checkpoint.'
                    );
                  }
                }
              )
            }
          };
        }
        assertNewPageToken(cursors, paginationToken, () =>
          twitterServiceError('X repeated a mentions cursor. The checkpoint was not advanced.')
        );
      }
      throw twitterServiceError('X did not finish the mentions window in eight pages.');
    }
  })
  .routingMatchers(async ctx => [
    { userId: await getAccountId(new TwitterClient(ctx.auth.token)) }
  ])
  .build();

export const newMention = SlateTrigger.create(spec, {
  key: 'new_mention',
  name: 'New Mention',
  description: 'Runs when a new post enters the connected account’s X mentions timeline.'
})
  .triggerGroup(mentionsTimeline)
  .scopes(allOf('tweet.read', 'users.read'))
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['postId', 'mentionedUserId', 'authorId', 'conversationId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { type, ...output } }) => ({
    type,
    id: eventId(output.mentionedUserId, output.originalPostId),
    output
  }))
  .build();
