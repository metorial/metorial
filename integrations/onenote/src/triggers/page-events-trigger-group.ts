import { createHash } from 'node:crypto';
import {
  assertNewPageToken,
  buildApiServiceError,
  createApiServiceError,
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client, resolvePageChangeLink } from '../lib/client';
import { spec } from '../spec';
import { graphPageSchema, pageEventSchema, pageOutputSchema } from './event-schemas';

let pageBudget = 4;
let cursorHistoryLimit = 32;
let seenLimit = 3000;
let overlapMs = 30 * 60 * 1000;
let maxWindowMs = 24 * 60 * 60 * 1000;
let link = z.string().min(1).max(8192);
let time = z.number().int().min(0).max(8_640_000_000_000_000);
let identity = z.object({ id: pageOutputSchema.shape.accountId });
let stateSchema = z
  .object({
    accountId: identity.shape.id,
    startedAt: time,
    checkpoint: time,
    scan: z
      .object({
        to: time,
        nextLink: link,
        visited: z
          .array(z.string().regex(/^[a-f0-9]{64}$/))
          .max(cursorHistoryLimit)
          .optional()
      })
      .optional(),
    seen: z.array(seenEntrySchema).max(seenLimit)
  })
  .refine(
    state =>
      state.startedAt <= state.checkpoint && (!state.scan || state.checkpoint < state.scan.to)
  );
let pageSchema = z.object({
  value: z.array(graphPageSchema).max(100),
  '@odata.nextLink': link.optional()
});

let hash = (value: string) => createHash('sha256').update(value).digest('hex');

let getAccountId = async (client: Client) =>
  parseWithServiceError(
    identity,
    await client.getCurrentUser(),
    'Microsoft Graph did not return the signed-in user ID.',
    { reason: 'onenote_page_poll_identity_missing' }
  ).id;

export let pageEvents = triggerGroup(spec, {
  key: 'page_events',
  name: 'OneNote Page Changes',
  description: 'Check the connected Microsoft account for new or modified OneNote pages.',
  eventSchema: pageEventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      try {
        let client = new Client({ token: ctx.auth.token });
        let accountId = await getAccountId(client);
        let now = Date.now();
        if (ctx.input.state == null) {
          return {
            events: [],
            updatedState: { accountId, startedAt: now, checkpoint: now, seen: [] }
          };
        }
        let saved = parseWithServiceError(
          stateSchema,
          ctx.input.state,
          'Invalid OneNote checkpoint.',
          {
            reason: 'onenote_page_poll_state_invalid'
          }
        );
        if (saved.accountId !== accountId) {
          throw createApiServiceError(
            'The OneNote checkpoint belongs to a different Microsoft account.',
            {
              reason: 'onenote_page_poll_scope_mismatch'
            }
          );
        }
        let from = Math.max(saved.startedAt, saved.checkpoint - overlapMs);
        let to = saved.scan?.to ?? Math.min(now, saved.checkpoint + maxWindowMs);
        if (to <= saved.checkpoint) return { events: [] };
        let nextLink = saved.scan?.nextLink;
        let seen = new Map(saved.seen.map(entry => [entry.key, entry.at]));
        let visited = new Set(saved.scan?.visited);
        if (nextLink) visited.add(hash(resolvePageChangeLink(nextLink, accountId)));
        let events: { payload: z.infer<typeof pageEventSchema>; idempotencyKey: string }[] =
          [];
        for (let index = 0; index < pageBudget; index++) {
          let page = parseWithServiceError(
            pageSchema,
            await client.listPageChanges({
              accountId,
              from: new Date(from).toISOString(),
              to: new Date(to).toISOString(),
              nextLink
            }),
            'Microsoft Graph returned an invalid OneNote page collection.',
            { reason: 'onenote_page_poll_response_invalid' }
          );
          for (let item of page.value) {
            let modifiedAt = Date.parse(item.lastModifiedDateTime);
            if (modifiedAt < from || modifiedAt >= to) continue;
            let eventId = hash(
              JSON.stringify([accountId, item.id, item.lastModifiedDateTime])
            );
            let key = seenEntryKey(eventId);
            if (seen.has(key)) continue;
            seen.set(key, modifiedAt);
            events.push({
              idempotencyKey: eventId,
              payload: {
                type: 'page.changed',
                eventId,
                page: {
                  accountId,
                  pageId: item.id,
                  title: item.title ?? undefined,
                  sectionId: item.parentSection?.id,
                  webUrl: item.links?.oneNoteWebUrl?.href,
                  createdDateTime: item.createdDateTime ?? undefined,
                  lastModifiedDateTime: item.lastModifiedDateTime
                }
              }
            });
          }
          nextLink = page['@odata.nextLink'];
          if (!nextLink) break;
          assertNewPageToken(visited, hash(resolvePageChangeLink(nextLink, accountId)), () =>
            createApiServiceError('Microsoft Graph repeated a OneNote page continuation.', {
              reason: 'onenote_page_poll_cursor_repeated'
            })
          );
        }
        return {
          events,
          updatedState: {
            ...saved,
            checkpoint: nextLink ? saved.checkpoint : to,
            scan: nextLink
              ? { to, nextLink, visited: [...visited].slice(-cursorHistoryLimit) }
              : undefined,
            seen: pruneSeenEntries(
              [...seen].map(([key, at]) => ({ key, at })),
              {
                cutoff: nextLink ? from : to - overlapMs,
                maxEntries: seenLimit,
                onOverflow: () =>
                  ctx.warn({
                    reason: 'onenote_page_poll_seen_limit',
                    message:
                      'Reached the recent OneNote change limit. Older revisions may be delivered again.'
                  })
              }
            )
          }
        };
      } catch (error) {
        throw buildApiServiceError(error, {
          providerLabel: 'Microsoft Graph',
          operation: 'check OneNote page changes',
          reason: 'onenote_page_poll_failed'
        });
      }
    }
  })
  .routingMatchers(async ctx => [
    { accountId: await getAccountId(new Client({ token: ctx.auth.token })) }
  ])
  .build();

export let pageChanged = SlateTrigger.create(spec, {
  key: 'page_changed',
  name: 'OneNote Page Added or Changed',
  description: 'A new or modified page was observed in the connected Microsoft account.'
})
  .triggerGroup(pageEvents)
  .input(pageEventSchema)
  .output(pageOutputSchema)
  .eventAttributes(['accountId', 'pageId', 'sectionId'])
  .matches(payload => pageEventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({ type: input.type, id: input.eventId, output: input.page }))
  .build();
