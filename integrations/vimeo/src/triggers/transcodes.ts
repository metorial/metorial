import { parseWithServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { VimeoClient } from '../lib/client';
import { invalid, uriId } from '../lib/native';
import { spec } from '../spec';

const lookback = 48 * 60 * 60 * 1000;
const pageSize = 100;
const maxPages = 10;
const videoIdSchema = z.string().regex(/^\d+$/);
const timestamp = z.iso.datetime({ offset: true });
const recentVideoSchema = z.object({
  uri: z.string(),
  name: z.string(),
  created_time: timestamp,
  status: z.string(),
  transcode: z
    .object({ status: z.enum(['in_progress', 'complete', 'error']).optional() })
    .nullish()
});
// Vimeo exposes availability before the nullable transcode object is populated.
const pendingAvailability = new Set([
  'uploading',
  'processing',
  'transcode_starting',
  'transcoding'
]);
const statusSchema = z.enum(['complete', 'error']);
const outputSchema = z.object({
  accountId: z.string(),
  videoId: videoIdSchema,
  title: z.string(),
  createdAt: timestamp,
  status: statusSchema
});
const stateSchema = z.object({
  accountId: z.string(),
  startedAt: z.number().int().nonnegative(),
  videos: z
    .array(
      z.object({
        videoId: videoIdSchema,
        at: z.number().int().nonnegative(),
        reported: z.array(statusSchema).max(2)
      })
    )
    .max(maxPages * pageSize * 2)
});

const accountMatcher = async (client: VimeoClient) => ({
  accountId: uriId((await client.getMe()).uri, 'users')
});
const key = (event: z.infer<typeof outputSchema>) =>
  `${event.accountId}:${event.videoId}:${event.status}`;

export const transcoding = triggerGroup(spec, {
  key: 'video_transcodes',
  name: 'Video Transcodes',
  description: 'Watch recently uploaded videos for successful or failed transcoding.',
  eventSchema: outputSchema
})
  .routingMatchers(async ({ auth }) => [await accountMatcher(new VimeoClient(auth.token))])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ({ auth, input }) => {
      const now = Date.now();
      const cutoff = now - lookback;
      const client = new VimeoClient(auth.token);
      const { accountId } = await accountMatcher(client);
      const previous =
        input.state == null
          ? null
          : parseWithServiceError(stateSchema, input.state, 'Vimeo transcoding checkpoint');
      if (previous && previous.accountId !== accountId)
        invalid('The Vimeo transcoding checkpoint belongs to a different account.');

      const startedAt = previous?.startedAt ?? now;
      const recent = new Map(
        (previous?.videos ?? [])
          .filter(video => video.at >= cutoff)
          .map(video => [video.videoId, video])
      );
      const visited = new Set<string>();
      const events: { payload: z.infer<typeof outputSchema>; idempotencyKey: string }[] = [];
      let last = Number.POSITIVE_INFINITY;
      let total: number | undefined;
      for (let page = 1; page <= maxPages; page++) {
        const result = await client.listMyVideos({
          page,
          perPage: pageSize,
          sort: 'date',
          direction: 'desc'
        });
        total ??= result.total;
        if (result.total !== total || result.data.length > pageSize)
          invalid(
            'Vimeo changed the video inventory while it was being polled. Retry the scan.'
          );
        let crossedCutoff = false;
        for (const raw of result.data) {
          const video = parseWithServiceError(recentVideoSchema, raw, 'Vimeo video transcode');
          const at = Date.parse(video.created_time);
          const videoId = parseWithServiceError(
            videoIdSchema,
            uriId(video.uri, 'videos'),
            'Vimeo video ID'
          );
          if (at > last || visited.has(videoId))
            invalid('Vimeo returned out-of-order or repeated videos. Retry the scan.');
          last = at;
          visited.add(videoId);
          if (at < cutoff) {
            crossedCutoff = true;
            continue;
          }
          const status = video.transcode?.status;
          if (at > now || (!status && !pendingAvailability.has(video.status))) continue;
          const tracked = recent.get(videoId);
          const reported = new Set(tracked?.reported);
          if ((status === 'complete' || status === 'error') && !reported.has(status)) {
            if (previous && (tracked || at >= startedAt)) {
              const payload = {
                accountId,
                videoId,
                title: video.name,
                createdAt: video.created_time,
                status
              };
              events.push({ payload, idempotencyKey: key(payload) });
            }
            reported.add(status);
          }
          recent.set(videoId, { videoId, at, reported: [...reported] });
        }
        const hasNext = Boolean(result.paging?.next);
        const exhausted = !hasNext && visited.size === total;
        if (crossedCutoff || exhausted) {
          const videos = [...recent.values()];
          if (videos.length > maxPages * pageSize * 2)
            invalid('Vimeo returned too many recent videos for the transcoding checkpoint.');
          return { events, updatedState: { accountId, startedAt, videos } };
        }
        if (!result.data.length || (!hasNext && result.paging))
          invalid('Vimeo ended pagination before the video scan was complete.');
      }
      return invalid('The Vimeo poll could not finish within ten pages of recent videos.');
    }
  })
  .build();

const transcodeTrigger = (
  status: z.infer<typeof statusSchema>,
  triggerKey: 'video_transcode_completed' | 'video_transcode_failed',
  name: string,
  type: 'video.transcode_completed' | 'video.transcode_failed'
) =>
  SlateTrigger.create(spec, { key: triggerKey, name })
    .triggerGroup(transcoding)
    .input(outputSchema.extend({ status: z.literal(status) }))
    .output(outputSchema)
    .eventAttributes(['accountId', 'videoId', 'status'])
    .matches(payload => {
      const result = outputSchema.safeParse(payload);
      return result.success && result.data.status === status;
    })
    .map(async ({ input }) => ({ type, id: key(input), output: input }))
    .build();

export const videoTranscodeCompleted = transcodeTrigger(
  'complete',
  'video_transcode_completed',
  'Video Transcode Completed',
  'video.transcode_completed'
);
export const videoTranscodeFailed = transcodeTrigger(
  'error',
  'video_transcode_failed',
  'Video Transcode Failed',
  'video.transcode_failed'
);
