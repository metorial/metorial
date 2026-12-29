import {
  allOf,
  anyOf,
  assertNewPageToken,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from '@slates/provider';
import { z } from 'zod';
import { InstagramClient } from '../lib/client';
import { instagramServiceError } from '../lib/errors';
import { spec } from '../spec';

const INSTAGRAM_API = 'https://graph.instagram.com';
const FACEBOOK_API = 'https://graph.facebook.com';
const hostSchema = z.enum([INSTAGRAM_API, FACEBOOK_API]);
const accountIdSchema = z.string().regex(/^\d{1,32}$/);
const MAX_PAGES = 20;
const MAX_SEEN = 1_000;
const OVERLAP_SECONDS = 60 * 60;
const SCAN_SECONDS = 24 * 60 * 60;
// Meta only exposes caption and media_product_type with Facebook Login.
const mediaFields = {
  [INSTAGRAM_API]: 'id,media_type,permalink,timestamp',
  [FACEBOOK_API]: 'id,caption,media_type,media_product_type,permalink,timestamp'
};
const secondSchema = z.number().int().nonnegative();

const mediaSchema = z.object({
  id: accountIdSchema,
  timestamp: z
    .string()
    .refine(value => /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value))),
  caption: z.string().nullish(),
  media_type: z.string().min(1),
  media_product_type: z.string().nullish(),
  permalink: z.url().nullish()
});
const listingSchema = z.object({
  data: z.array(mediaSchema).max(100),
  paging: z
    .object({
      next: z.string().min(1).optional(),
      cursors: z.object({ after: z.string().min(1).optional() }).optional()
    })
    .optional()
});
const outputSchema = z.object({
  accountId: accountIdSchema,
  mediaId: accountIdSchema,
  publishedAt: z.iso.datetime(),
  mediaType: z.string().min(1),
  mediaProductType: z.string().optional(),
  caption: z.string().optional(),
  permalink: z.url().optional()
});
const eventSchema = outputSchema.extend({
  type: z.literal('media.published'),
  apiHost: hostSchema
});
type Event = z.infer<typeof eventSchema>;
const stateSchema = z.strictObject({
  version: z.literal(1),
  apiHost: hostSchema,
  accountId: accountIdSchema,
  activatedAt: secondSchema,
  checkpoint: secondSchema,
  seen: z.array(seenEntrySchema).max(MAX_SEEN)
});

const eventId = ({ accountId, mediaId }: Pick<Event, 'accountId' | 'mediaId'>) =>
  `${accountId}:${mediaId}`;
const matcher = (accountId: string, apiHost: z.infer<typeof hostSchema>) => ({
  accountId,
  apiHost
});
const failed = (message: string) =>
  instagramServiceError(`${message} No Instagram media checkpoint was advanced.`);

async function connectedAccount(
  auth: { token: string; userId?: string; apiBaseUrl?: string },
  apiVersion: string
) {
  const host = hostSchema.safeParse(auth.apiBaseUrl ?? FACEBOOK_API);
  if (!host.success)
    throw instagramServiceError('Reconnect this Instagram account to check its media.');
  const apiHost = host.data;
  const client = new InstagramClient({ token: auth.token, apiBaseUrl: apiHost, apiVersion });
  let userId: unknown = auth.userId;
  if (apiHost === INSTAGRAM_API) {
    // Meta distinguishes the app-scoped `id` from the account ID used by /<IG_ID>/media.
    const profile = await client.getProfile('me', 'user_id');
    // Meta's get-started example wraps the /me fields in `data`; accept the bare node too.
    userId = profile?.data?.[0]?.user_id ?? profile?.user_id;
  }
  const account = accountIdSchema.safeParse(userId);
  if (!account.success) {
    throw instagramServiceError(
      'Reconnect using an Instagram professional account to check its media.'
    );
  }
  return { client, accountId: account.data, apiHost };
}

function nextPage(
  paging: z.infer<typeof listingSchema>['paging'],
  apiHost: z.infer<typeof hostSchema>,
  currentUntil: number
) {
  if (!paging?.next) return;
  const parsed = z.url().safeParse(paging.next);
  if (!parsed.success) throw failed('Instagram returned an invalid pagination link.');
  const url = new URL(parsed.data);
  if (url.origin !== apiHost || url.username || url.password) {
    throw failed('Instagram returned an invalid pagination link.');
  }
  // Use only continuation parameters, never an absolute URL or token returned in the list.
  const after = url.searchParams.get('after');
  if (after) return { after, until: currentUntil };
  const until = url.searchParams.get('until');
  if (until && Number(until) !== currentUntil) {
    if (/^\d+$/.test(until) && Number(until) < currentUntil) return { until: Number(until) };
    throw failed('Instagram returned a pagination link with an invalid time boundary.');
  }
  if (paging.cursors?.after) return { after: paging.cursors.after, until: currentUntil };
  throw failed('Instagram returned a pagination link without a valid continuation.');
}

export const mediaEvents = triggerGroup(spec, {
  key: 'media_events',
  name: 'Instagram Media Events',
  description: 'Checks the connected professional account for newly published media.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { client, accountId, apiHost } = await connectedAccount(
        ctx.auth,
        ctx.config.apiVersion
      );
      const now = Math.floor(Date.now() / 1000);
      const parsed = stateSchema.nullable().safeParse(ctx.input.state);
      if (!parsed.success) throw failed('The saved Instagram media checkpoint is invalid.');
      const previous = parsed.data;
      if (previous && (previous.accountId !== accountId || previous.apiHost !== apiHost)) {
        throw failed(
          'The saved Instagram media checkpoint belongs to a different account or login method.'
        );
      }
      if (
        previous &&
        (previous.activatedAt > previous.checkpoint ||
          previous.checkpoint > now ||
          previous.seen.some(
            entry => entry.at <= previous.activatedAt || entry.at >= previous.checkpoint
          ))
      ) {
        throw failed('The saved Instagram media checkpoint contains inconsistent timestamps.');
      }
      const updatedState: z.infer<typeof stateSchema> = previous ?? {
        version: 1,
        accountId,
        apiHost,
        activatedAt: now,
        checkpoint: now,
        seen: []
      };
      if (!previous || previous.checkpoint === now) return { events: [], updatedState };

      const from = Math.max(previous.activatedAt, previous.checkpoint - OVERLAP_SECONDS);
      const to = Math.min(now, previous.checkpoint + SCAN_SECONDS);
      const events: { payload: Event; idempotencyKey: string }[] = [];
      const seen = new Map(previous.seen.map(entry => [entry.key, entry]));
      const tokens = new Set<string>();
      let until = to;
      let after: string | undefined;
      for (let page = 1; ; page++) {
        const parsedPage = listingSchema.safeParse(
          await client.listMedia(accountId, {
            fields: mediaFields[apiHost],
            limit: 100,
            since: Math.max(0, from - 1),
            until,
            after
          })
        );
        if (!parsedPage.success) throw failed('Instagram returned an invalid media listing.');
        for (const media of parsedPage.data.data) {
          const at = Date.parse(media.timestamp) / 1000;
          if (at <= previous.activatedAt || at < from || at >= to) continue;
          const idempotencyKey = eventId({ accountId, mediaId: media.id });
          const key = seenEntryKey(idempotencyKey);
          if (seen.has(key)) continue;
          seen.set(key, { key, at });
          events.push({
            idempotencyKey,
            payload: {
              type: 'media.published',
              apiHost,
              accountId,
              mediaId: media.id,
              publishedAt: new Date(at * 1000).toISOString(),
              mediaType: media.media_type,
              mediaProductType: media.media_product_type ?? undefined,
              caption: media.caption ?? undefined,
              permalink: media.permalink ?? undefined
            }
          });
        }
        const next = nextPage(parsedPage.data.paging, apiHost, until);
        // Media is listed newest first; a page entirely before the window ends the scan even
        // when the listing ignores `since`.
        const pastWindow =
          parsedPage.data.data.length > 0 &&
          parsedPage.data.data.every(media => Date.parse(media.timestamp) / 1000 < from);
        if (!next || pastWindow) break;
        if (page >= MAX_PAGES)
          throw failed(`Instagram media polling exceeded ${MAX_PAGES} pages.`);
        assertNewPageToken(tokens, JSON.stringify(next), () =>
          failed('Instagram repeated a pagination continuation.')
        );
        ({ after, until } = next);
      }
      return {
        events,
        updatedState: {
          ...updatedState,
          checkpoint: to,
          seen: pruneSeenEntries(seen.values(), {
            cutoff: to - OVERLAP_SECONDS,
            maxEntries: MAX_SEEN,
            onOverflow: () => {
              throw failed(`Instagram returned more than ${MAX_SEEN} recent media items.`);
            }
          })
        }
      };
    }
  })
  .routingMatchers(async ctx => {
    const { accountId, apiHost } = await connectedAccount(ctx.auth, ctx.config.apiVersion);
    return [matcher(accountId, apiHost)];
  })
  .build();

export const newMedia = SlateTrigger.create(spec, {
  key: 'new_media',
  name: 'New Instagram Media',
  description:
    'Runs when a new photo, video, reel, or carousel appears in the connected account’s media.'
})
  .triggerGroup(mediaEvents)
  .scopes(
    allOf(
      anyOf('instagram_business_basic', 'instagram_basic'),
      anyOf('instagram_business_basic', 'pages_read_engagement', 'pages_show_list')
    )
  )
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['accountId', 'mediaId', 'mediaType', 'mediaProductType'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ctx => {
    const { type, apiHost, ...output } = ctx.input;
    const connected = await connectedAccount(ctx.auth, ctx.config.apiVersion);
    if (connected.accountId !== output.accountId || connected.apiHost !== apiHost) {
      throw instagramServiceError('This media belongs to a different Instagram connection.');
    }
    return { type, id: eventId(output), output };
  })
  .build();
