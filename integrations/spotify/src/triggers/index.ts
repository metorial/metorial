import { anyOf, createApiServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { SpotifyClient } from '../lib/client';
import { validatePageLinks } from '../lib/types';
import { spec } from '../spec';

const overlap = 30 * 60_000;
const path = '/me/player/recently-played';
const millis = z.int().nonnegative();
const state = z
  .object({
    userId: z.string().min(1),
    startedAt: millis,
    through: millis,
    seen: z.array(z.tuple([z.string().min(1), millis])).max(1000)
  })
  .refine(value => value.startedAt <= value.through);
const output = z.object({
  userId: z.string().min(1),
  playedAt: z.iso.datetime(),
  trackId: z.string().nullable(),
  trackUri: z.string().min(1),
  name: z.string(),
  artists: z.array(z.object({ id: z.string(), name: z.string() })),
  albumId: z.string(),
  contextUri: z.string().nullable()
});
const eventSchema = output.extend({ event: z.literal('track.played') });
type Event = z.infer<typeof eventSchema>;
const eventId = (event: Event) =>
  JSON.stringify([event.userId, event.playedAt, event.trackUri]);
const fail = (message: string) =>
  createApiServiceError(message, { reason: 'spotify_history_poll' });

export const historyEvents = triggerGroup(spec, {
  key: 'playback_history',
  name: 'Spotify Playback History',
  description: 'Watch new tracks in your Spotify listening history.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const client = new SpotifyClient({ ...ctx.auth });
      const now = Date.now();
      const me = await client.getCurrentUser();
      const owner = me.account_id || me.id;
      if (!owner) throw fail('Spotify did not return a listening history owner.');
      if (ctx.input.state == null)
        return {
          events: [],
          updatedState: { userId: owner, startedAt: now, through: now, seen: [] }
        };
      const saved = state.safeParse(ctx.input.state);
      if (!saved.success || saved.data.userId !== owner)
        throw fail('The Spotify listening history checkpoint does not match this user.');
      if (now <= saved.data.through) return { events: [] };
      const start = Math.max(saved.data.startedAt, saved.data.through - overlap);
      const seen = new Map(saved.data.seen);
      const fresh: { payload: Event; idempotencyKey: string }[] = [];
      let before = now;
      let scanned = 0;
      for (let pageIndex = 0; pageIndex < 10; pageIndex++) {
        const page = await client.getRecentlyPlayed({ limit: 50, before: String(before) });
        scanned += page.items.length;
        let oldest = before;
        for (const item of page.items) {
          const date = z.iso.datetime({ offset: true }).safeParse(item.played_at);
          const time = date.success ? Date.parse(date.data) : Number.NaN;
          if (!Number.isFinite(time) || time >= before)
            throw fail('Spotify returned a play outside the requested cursor boundary.');
          oldest = Math.min(oldest, time);
          if (time < start) continue;
          const track = item.track;
          const payload = {
            event: 'track.played' as const,
            userId: owner,
            playedAt: new Date(time).toISOString(),
            trackId: track.id || null,
            trackUri: track.uri,
            name: track.name,
            artists: track.artists.map(({ id, name }) => ({ id, name })),
            albumId: track.album.id,
            contextUri: item.context?.uri ?? null
          };
          if (!eventSchema.safeParse(payload).success)
            throw fail('Spotify returned an invalid track play.');
          const key = eventId(payload);
          if (!seen.has(key)) fresh.push({ payload, idempotencyKey: key });
          seen.set(key, time);
        }
        if (!page.next || oldest < start) {
          if (scanned >= 50 && oldest >= start) {
            ctx.warn({
              reason: 'spotify_history_window_may_be_truncated',
              message:
                'Spotify reached the end of recent history before the previous checkpoint.'
            });
          }
          const updatedState = state.safeParse({
            ...saved.data,
            through: now,
            seen: [...seen].filter(([, time]) => time >= now - overlap)
          });
          if (!updatedState.success)
            throw fail('Spotify returned too many plays in the overlap window.');
          return {
            events: fresh.sort((a, b) => a.payload.playedAt.localeCompare(b.payload.playedAt)),
            updatedState: updatedState.data
          };
        }
        validatePageLinks(page, path);
        const next = new URL(page.next).searchParams;
        if (
          next.getAll('before').length !== 1 ||
          next.has('after') ||
          oldest >= before ||
          next.get('before') !== String(oldest)
        )
          throw fail('Spotify did not provide a progressing listening-history cursor.');
        before = oldest;
      }
      throw fail(
        'Spotify listening history exceeded 10 pages; the checkpoint was not advanced.'
      );
    }
  })
  .routingMatchers(async ctx => {
    const me = await new SpotifyClient({ ...ctx.auth }).getCurrentUser();
    const userId = me.account_id || me.id;
    return userId ? [{ userId }] : [];
  })
  .build();

export const trackPlayed = SlateTrigger.create(spec, {
  key: 'track_played',
  name: 'Track Played'
})
  .triggerGroup(historyEvents)
  .scopes(anyOf('user-read-recently-played'))
  .input(eventSchema)
  .output(output)
  .eventAttributes(['trackId', 'trackUri', 'albumId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { event, ...output } }) => ({
    type: event,
    id: eventId({ event, ...output }),
    output
  }))
  .build();
