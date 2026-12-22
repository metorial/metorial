import { assertNewPageToken, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { fail } from '../lib/native';
import { spec } from '../spec';

const userUrn = z.string().regex(/^soundcloud:users:[1-9]\d*$/);
const trackUrn = z.string().regex(/^soundcloud:tracks:[1-9]\d*$/);
const overlap = 60 * 60_000;
const millis = z.int().nonnegative();
const state = z
  .object({
    userUrn,
    startedAt: millis,
    through: millis,
    seen: z.array(z.tuple([trackUrn, millis])).max(4000)
  })
  .refine(value => value.startedAt <= value.through);
const output = z.object({
  userUrn,
  trackUrn,
  title: z.string(),
  createdAt: z.iso.datetime(),
  permalinkUrl: z.string().nullable(),
  sharing: z.string().nullable()
});
const eventSchema = output.extend({ event: z.literal('track.uploaded') });
type Event = z.infer<typeof eventSchema>;
const eventId = (id: string) => `track.uploaded:${id}`;

function createdAt(value: string | null | undefined) {
  // The official examples include this legacy timestamp alongside ISO timestamps.
  const iso = value?.replace(
    /^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}:\d{2}:\d{2}) ([+-]\d{2})(\d{2})$/,
    '$1-$2-$3T$4$5:$6'
  );
  const date = z.iso.datetime({ offset: true }).safeParse(iso);
  const time = date.success ? Date.parse(date.data) : Number.NaN;
  if (!Number.isFinite(time))
    throw fail('SoundCloud returned a track without a valid upload timestamp.');
  return time;
}

export const uploadEvents = triggerGroup(spec, {
  key: 'track_uploads',
  name: 'SoundCloud Track Uploads',
  description: 'Watch new tracks uploaded to your SoundCloud account.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const client = new Client(ctx.auth);
      const now = Date.now();
      const me = await client.getMe();
      if (!userUrn.safeParse(me.urn).success)
        throw fail('SoundCloud did not return a valid user ID.');
      if (ctx.input.state == null)
        return {
          events: [],
          updatedState: { userUrn: me.urn, startedAt: now, through: now, seen: [] }
        };
      const saved = state.safeParse(ctx.input.state);
      if (!saved.success || saved.data.userUrn !== me.urn)
        throw fail('The SoundCloud upload checkpoint does not match this user.');
      if (now <= saved.data.through) return { events: [] };
      const start = Math.max(saved.data.startedAt, saved.data.through - overlap);
      const seen = new Map(saved.data.seen);
      const cursors = new Set<string>();
      const events: { payload: Event; idempotencyKey: string }[] = [];
      let nextHref: string | undefined;
      let last = Number.POSITIVE_INFINITY;
      for (let pageIndex = 0; pageIndex < 10; pageIndex++) {
        const page = await client.getMyTracks({ limit: 200, nextHref, sort: 'desc' });
        for (const track of page.collection) {
          const time = createdAt(track.created_at);
          if (time > last)
            throw fail('SoundCloud returned uploads out of descending date order.');
          last = time;
          if (time < start || time >= now) continue;
          if (track.user && track.user.urn !== me.urn)
            throw fail('SoundCloud returned a track belonging to a different user.');
          const payload = {
            event: 'track.uploaded' as const,
            userUrn: me.urn,
            trackUrn: track.urn,
            title: track.title,
            createdAt: new Date(time).toISOString(),
            permalinkUrl: track.permalink_url ?? null,
            sharing: track.sharing ?? null
          };
          if (!eventSchema.safeParse(payload).success)
            throw fail('SoundCloud returned an invalid upload.');
          if (!seen.has(track.urn))
            events.push({ payload, idempotencyKey: eventId(track.urn) });
          seen.set(track.urn, time);
        }
        if (!page.next_href || last < start) {
          const updatedState = state.safeParse({
            ...saved.data,
            through: now,
            seen: [...seen].filter(([, time]) => time >= now - overlap)
          });
          if (!updatedState.success)
            throw fail('SoundCloud returned too many uploads in the overlap window.');
          return {
            events: events.sort((a, b) =>
              a.payload.createdAt.localeCompare(b.payload.createdAt)
            ),
            updatedState: updatedState.data
          };
        }
        assertNewPageToken(cursors, page.next_href, () =>
          fail('SoundCloud repeated an upload cursor.')
        );
        nextHref = page.next_href;
      }
      throw fail('SoundCloud uploads exceeded 10 pages; the checkpoint was not advanced.');
    }
  })
  .routingMatchers(async ctx => {
    if (ctx.auth.authMode === 'client_credentials') return [];
    const me = await new Client(ctx.auth).getMe();
    return [{ userUrn: me.urn }];
  })
  .build();

export const trackUploaded = SlateTrigger.create(spec, {
  key: 'track_uploaded',
  name: 'Track Uploaded'
})
  .triggerGroup(uploadEvents)
  .authMethods(['oauth'])
  .input(eventSchema)
  .output(output)
  .eventAttributes(['trackUrn', 'userUrn', 'sharing'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { event, ...output } }) => ({
    type: event,
    id: eventId(output.trackUrn),
    output
  }))
  .build();
