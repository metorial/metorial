import {
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { providerId, TypefullyClient } from '../lib/client';
import { spec } from '../spec';

const overlap = 30 * 60_000;
const pageSize = 50;
const link = z.string().nullable();
const outputSchema = z.object({
  draftId: z.string().describe('Draft ID'),
  socialSetId: z.string().describe('Social set ID'),
  title: z.string().nullable().describe('Draft title'),
  preview: z.string().nullable().describe('Text preview'),
  publishedAt: z.string().describe('Publication timestamp'),
  privateUrl: link.describe('Link to the draft in Typefully'),
  shareUrl: link.describe('Public share link'),
  xUrl: link.describe('Published post on X'),
  linkedinUrl: link.describe('Published post on LinkedIn'),
  threadsUrl: link.describe('Published post on Threads'),
  blueskyUrl: link.describe('Published post on Bluesky'),
  mastodonUrl: link.describe('Published post on Mastodon')
});
const stateSchema = z.object({
  start: z.number(),
  since: z.number(),
  seen: z.array(z.object({ key: z.string(), at: z.number() }))
});

let text = (value: unknown) => (typeof value === 'string' && value ? value : null);

export let draftEvents = triggerGroup(spec, {
  key: 'draft_events',
  name: 'Draft Events',
  eventSchema: outputSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let now = Date.now();
      if (ctx.input.state == null) {
        return { events: [], updatedState: { start: now, since: now, seen: [] } };
      }
      let state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'The saved Typefully publication checkpoint is invalid.'
      );
      let from = Math.max(state.start, state.since - overlap);
      let client = new TypefullyClient(ctx.auth.token);
      let socialSetIds: string[] = [];
      for (let page = 0; ; page++) {
        let response = await client.listSocialSets({
          limit: pageSize,
          offset: page * pageSize
        });
        socialSetIds.push(...response.results.map(set => providerId(set.id)));
        if (!response.next) break;
      }

      let seen = new Set(state.seen.map(entry => entry.key));
      let fresh: { key: string; at: number }[] = [];
      let events: { payload: z.infer<typeof outputSchema>; idempotencyKey: string }[] = [];
      for (let socialSetId of socialSetIds) {
        // Newest first, so this ends at the first draft older than the window.
        for (let page = 0; ; page++) {
          let response = await client.listDrafts({
            socialSetId,
            status: 'published',
            orderBy: '-published_at',
            limit: pageSize,
            offset: page * pageSize
          });
          let reachedOlder = false;
          for (let draft of response.results) {
            let at = Date.parse(draft.published_at ?? '');
            if (Number.isNaN(at)) continue;
            if (at < from) {
              reachedOlder = true;
              continue;
            }
            let draftId = providerId(draft.id);
            let key = seenEntryKey(draftId);
            if (seen.has(key)) continue;
            seen.add(key);
            fresh.push({ key, at });
            events.push({
              idempotencyKey: draftId,
              payload: {
                draftId,
                socialSetId,
                title: text(draft.draft_title),
                preview: text(draft.preview),
                publishedAt: draft.published_at!,
                privateUrl: text(draft.private_url),
                shareUrl: text(draft.share_url),
                xUrl: text(draft.x_published_url),
                linkedinUrl: text(draft.linkedin_published_url),
                threadsUrl: text(draft.threads_published_url),
                blueskyUrl: text(draft.bluesky_published_url),
                mastodonUrl: text(draft.mastodon_published_url)
              }
            });
          }
          if (reachedOlder || !response.next) break;
        }
      }
      return {
        events,
        updatedState: {
          start: state.start,
          since: now,
          seen: pruneSeenEntries([...state.seen, ...fresh], {
            cutoff: now - overlap,
            maxEntries: 5000
          })
        }
      };
    }
  })
  .build();

export let draftPublished = SlateTrigger.create(spec, {
  key: 'draft_published',
  name: 'Draft Published',
  description: 'Triggers when a draft is published from any accessible social set.'
})
  .triggerGroup(draftEvents)
  .input(outputSchema)
  .output(outputSchema)
  .eventAttributes(['socialSetId'])
  .matches(payload => outputSchema.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'draft.published', id: input.draftId, output: input }))
  .build();
