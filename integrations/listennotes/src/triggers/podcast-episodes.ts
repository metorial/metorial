import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const selection = z.object({
  podcastId: z
    .string()
    .regex(/^[A-Za-z0-9_-]+$/)
    .max(128)
    .describe('Podcast ID from Search Podcasts.')
});
const millis = z.number().int().nonnegative();
const episode = z.object({
  id: z.string().min(1),
  title: z.string(),
  pub_date_ms: millis,
  listennotes_url: z.string().nullish()
});
const page = z.object({
  id: z.string().min(1),
  episodes: z.array(episode),
  next_episode_pub_date: millis.nullish()
});
const eventSchema = selection.extend({
  episodeId: episode.shape.id,
  title: episode.shape.title,
  publishedAtMs: millis,
  url: z.string().nullable()
});
const intervalSeconds = 8 * 60 * 60;
const overlap = 24 * 60 * 60_000;
const maxPages = 10;
const maxSeen = 1000;
const checkpoint = selection
  .extend({
    connection: z.string(),
    started: millis,
    through: millis,
    scan: z.object({ until: millis, cursor: z.number().int().positive() }).optional(),
    seen: z.array(seenEntrySchema).max(maxSeen)
  })
  .refine(
    state =>
      state.started <= state.through && (!state.scan || state.scan.until > state.through)
  );
const fingerprint = (baseUrl: string, token: string) =>
  createHash('sha256')
    .update(JSON.stringify([baseUrl, token]))
    .digest('hex');
const eventId = (episodeId: string) => `episode:${episodeId}`;
const production = 'https://listen-api.listennotes.com/api/v2';

export const podcastEpisodes = triggerGroup(spec, {
  key: 'podcast_episodes',
  name: 'Podcast Episodes',
  description: 'Watch a selected podcast for new episodes indexed by Listen Notes.',
  selectionSchema: selection,
  eventSchema
})
  .routingMatchers(async ctx =>
    ctx.auth?.token ? [{ connection: fingerprint(ctx.config.baseUrl, ctx.auth.token) }] : []
  )
  .polling({
    intervalSeconds,
    pollEvents: async ctx => {
      const { podcastId } = parseWithServiceError(
        selection,
        ctx.input.selection,
        'Select a Listen Notes podcast.'
      );
      const token = ctx.auth?.token;
      if (!token?.trim() || ctx.config.baseUrl !== production)
        throw createApiServiceError(
          'Connect a production Listen Notes API key to watch episodes.'
        );
      const connection = fingerprint(ctx.config.baseUrl, token);
      const client = new Client({ token, baseUrl: ctx.config.baseUrl });
      const previous =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'Invalid saved Listen Notes checkpoint.'
            );
      const state =
        previous?.connection === connection && previous.podcastId === podcastId
          ? previous
          : null;
      const now = Date.now();
      if (state && !state.scan && now <= state.through) return { events: [] };
      const cutoff = state ? Math.max(state.started, state.through - overlap) : now;
      const until = state?.scan?.until ?? now;
      const seen = new Map(state?.seen.map(entry => [entry.key, entry]));
      let nextEpisodePubDate = state?.scan?.cursor;
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];

      for (let index = 0; index < maxPages; index++) {
        const result = parseWithServiceError(
          page,
          await client.getPodcast({ podcastId, nextEpisodePubDate, sort: 'recent_first' }),
          'Listen Notes returned invalid podcast episode data.'
        );
        if (result.id !== podcastId)
          throw createApiServiceError(
            'Listen Notes returned episodes for a different podcast.'
          );
        for (const row of result.episodes) {
          if (!state || row.pub_date_ms < cutoff || row.pub_date_ms >= until) continue;
          const idempotencyKey = eventId(row.id);
          const key = seenEntryKey(idempotencyKey);
          if (seen.has(key)) continue;
          seen.set(key, { key, at: row.pub_date_ms });
          events.push({
            idempotencyKey,
            payload: {
              podcastId,
              episodeId: row.id,
              title: row.title,
              publishedAtMs: row.pub_date_ms,
              url: row.listennotes_url ?? null
            }
          });
        }
        if (
          !state ||
          !result.episodes.length ||
          result.episodes.some(row => row.pub_date_ms < cutoff) ||
          result.next_episode_pub_date == null ||
          result.next_episode_pub_date === 0
        ) {
          nextEpisodePubDate = undefined;
          break;
        }
        if (
          nextEpisodePubDate !== undefined &&
          result.next_episode_pub_date >= nextEpisodePubDate
        )
          throw createApiServiceError(
            'Listen Notes returned an invalid episode pagination cursor.'
          );
        nextEpisodePubDate = result.next_episode_pub_date;
      }
      // Events from a partial batch and its cursor are committed together.
      const scan =
        nextEpisodePubDate === undefined ? undefined : { until, cursor: nextEpisodePubDate };
      events.sort((left, right) => left.payload.publishedAtMs - right.payload.publishedAtMs);
      return {
        events,
        updatedState: {
          podcastId,
          connection,
          started: state?.started ?? now,
          through: scan ? (state?.through ?? now) : until,
          ...(scan ? { scan } : {}),
          seen: pruneSeenEntries(seen.values(), {
            cutoff: scan ? cutoff : until - overlap,
            maxEntries: maxSeen,
            onOverflow: dropped => ctx.warn(`listennotes_episode_dedup_limit: ${dropped}`)
          })
        }
      };
    }
  })
  .build();

export const podcastEpisodePublished = SlateTrigger.create(spec, {
  key: 'podcast_episode_published',
  name: 'Podcast Episode Published'
})
  .triggerGroup(podcastEpisodes)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['podcastId', 'episodeId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'podcast.episode_published',
    id: eventId(input.episodeId),
    output: input
  }))
  .build();
