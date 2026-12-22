import {
  allOf,
  createApiServiceError,
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntrySchema,
  triggerGroup
} from '@slates/provider';
import { z } from 'zod';
import { TikTokConsumerClient } from '../lib/client';
import { spec } from '../spec';

const MAX_PAGES = 4;
const MAX_SEEN = 2000;
const OVERLAP_SECONDS = 30 * 60;
const openId = z.string().min(1).max(256);
const seconds = z.number().int().min(0).max(253402300799);
const millis = z.number().int().min(0).max(253402300799999);
const outputSchema = z.object({
  openId,
  videoId: z.string().min(1).max(128),
  postedAt: z.iso.datetime(),
  title: z.string().optional(),
  shareUrl: z.string().optional()
});
const eventSchema = outputSchema.extend({ type: z.literal('video.posted') });
const pageSchema = z.object({
  videos: z
    .array(
      z.object({
        id: outputSchema.shape.videoId,
        create_time: seconds,
        title: outputSchema.shape.title,
        share_url: outputSchema.shape.shareUrl
      })
    )
    .max(20),
  cursor: millis,
  has_more: z.boolean()
});
const stateSchema = z.object({
  openId,
  startedAt: seconds,
  checkpoint: seconds,
  seen: z.array(seenEntrySchema).max(MAX_SEEN),
  scan: z.object({ until: seconds, cursor: millis }).nullable()
});

async function getOwner(client: TikTokConsumerClient) {
  return parseWithServiceError(
    z.object({ open_id: openId }),
    await client.getUserInfo(['open_id']),
    'TikTok did not return the connected account ID.'
  ).open_id;
}

export const publicVideos = triggerGroup(spec, {
  key: 'public_videos',
  name: 'Public TikTok Video Posts',
  description: 'Checks the connected TikTok account for newly posted public videos.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const client = new TikTokConsumerClient({ token: ctx.auth.token });
      const owner = await getOwner(client);
      const now = Math.floor(Date.now() / 1000);
      if (ctx.input.state == null) {
        return {
          events: [],
          updatedState: {
            openId: owner,
            startedAt: now,
            checkpoint: now,
            seen: [],
            scan: null
          }
        };
      }

      const state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'The saved TikTok video checkpoint is invalid.'
      );
      const until = state.scan?.until ?? now;
      if (
        state.openId !== owner ||
        state.startedAt > state.checkpoint ||
        state.checkpoint > until ||
        until > now
      ) {
        throw createApiServiceError(
          'The saved TikTok video checkpoint does not match the connected account or time window.'
        );
      }

      const from = Math.max(state.startedAt + 1, state.checkpoint - OVERLAP_SECONDS);
      const seen = new Map(
        state.seen.filter(entry => entry.at >= from).map(entry => [entry.key, entry.at])
      );
      let cursor = state.scan?.cursor ?? (until + 1) * 1000;
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      for (let i = 0; i < MAX_PAGES; i++) {
        const page = parseWithServiceError(
          pageSchema,
          await client.listVideoPage({
            fields: ['id', 'create_time', 'title', 'share_url'],
            cursor
          }),
          'TikTok returned an invalid video page.'
        );
        for (const video of page.videos) {
          if (video.create_time < from || video.create_time > until || seen.has(video.id))
            continue;
          seen.set(video.id, video.create_time);
          events.push({
            idempotencyKey: `${owner}:${video.id}`,
            payload: {
              type: 'video.posted',
              openId: owner,
              videoId: video.id,
              postedAt: new Date(video.create_time * 1000).toISOString(),
              title: video.title,
              shareUrl: video.share_url
            }
          });
        }

        const complete = !page.has_more || page.videos.some(video => video.create_time < from);
        if (!complete && page.cursor >= cursor) {
          throw createApiServiceError('TikTok did not move the video cursor back in time.');
        }
        cursor = page.cursor;
        if (complete || i === MAX_PAGES - 1) {
          const checkpoint = complete ? until : state.checkpoint;
          return {
            events,
            updatedState: {
              ...state,
              checkpoint,
              scan: complete ? null : { until, cursor },
              seen: pruneSeenEntries(
                [...seen].map(([key, at]) => ({ key, at })),
                {
                  cutoff: Math.max(state.startedAt + 1, checkpoint - OVERLAP_SECONDS),
                  maxEntries: MAX_SEEN,
                  onOverflow: () => {
                    throw createApiServiceError(
                      'Too many recent TikTok videos to save the checkpoint.'
                    );
                  }
                }
              )
            }
          };
        }
      }
      return { events: [] };
    }
  })
  .routingMatchers(async ctx => [
    { openId: await getOwner(new TikTokConsumerClient({ token: ctx.auth.token })) }
  ])
  .build();

export const publicVideoPosted = SlateTrigger.create(spec, {
  key: 'public_video_posted',
  name: 'Public TikTok Video Posted',
  description: 'Runs when a new public video is visible on the connected TikTok account.'
})
  .triggerGroup(publicVideos)
  .scopes(allOf('video.list', 'user.info.basic'))
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['openId', 'videoId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { type, ...output } }) => ({ type, id: output.videoId, output }))
  .build();
