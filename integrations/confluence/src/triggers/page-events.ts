import {
  assertNewPageToken,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from '@slates/provider';
import { z } from 'zod';
import { normalizeCloudId } from '../lib/client';
import { confluenceServiceError } from '../lib/errors';
import { type AuthOutput, createClient } from '../lib/helpers';
import { spec } from '../spec';

const OVERLAP_MS = 60 * 60 * 1000;
const MAX_PAGES = 4;
const MAX_SEEN = 4000;
const timestamp = z.iso.datetime({ offset: true });
const id = z.string().regex(/^\d+$/);
const page = z.object({
  id,
  spaceId: id,
  title: z.string(),
  status: z.literal('current'),
  parentId: id.nullish(),
  version: z.object({ number: z.number().int().positive(), createdAt: timestamp }),
  _links: z.object({ webui: z.string() }).optional()
});
const pageList = z.object({
  results: z.array(page),
  _links: z.object({ next: z.string().min(1).optional() }).optional()
});
const output = z.object({
  cloudId: z.string(),
  pageId: id,
  spaceId: id,
  parentId: id.nullable(),
  title: z.string(),
  version: z.number().int().positive(),
  versionCreatedAt: timestamp,
  webPath: z.string().optional()
});
const event = output.extend({
  type: z.enum(['page.published', 'page.updated'])
});
const eventId = (value: z.infer<typeof event>) =>
  `${value.cloudId}:${value.pageId}:${value.version}`;

const cursorSchema = z.string().min(1).max(4096);
const stateSchema = z.object({
  scope: z.string(),
  checkpoint: z.number().int().nonnegative(),
  scan: z.object({ to: z.number().int().nonnegative(), cursor: cursorSchema }).optional(),
  seen: z.array(seenEntrySchema).max(MAX_SEEN)
});

const getNextCursor = (next: string | undefined) => {
  if (!next) return undefined;
  // Only extract the opaque cursor. Never follow URLs returned by the API.
  try {
    const link = new URL(next, 'https://api.atlassian.com');
    const parsed = cursorSchema.safeParse(link.searchParams.get('cursor'));
    if (parsed.success) return parsed.data;
  } catch {
    // Report the same upstream failure for a malformed URL and a missing cursor.
  }
  throw confluenceServiceError('Confluence returned an invalid page cursor.');
};

const connect = async (auth: AuthOutput) => {
  if (!auth.cloudId)
    throw confluenceServiceError(
      'Published Page Changes requires a Confluence Cloud connection.'
    );
  const cloudId = normalizeCloudId(auth.cloudId).toLowerCase();
  const client = createClient({ ...auth, cloudId }, {});
  const { accountId } = await client.getCurrentUser();
  if (!accountId)
    throw confluenceServiceError('Confluence did not return the connected account ID.');
  return { client, cloudId, accountId };
};

export let pageEvents = triggerGroup(spec, {
  key: 'page_events',
  name: 'Published Page Changes',
  description:
    'Checks for new published page versions visible to the connected Confluence Cloud account.',
  eventSchema: event
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { client, cloudId, accountId } = await connect(ctx.auth);
      const scope = JSON.stringify([cloudId, accountId]);
      const now = Date.now();
      const parsed = stateSchema.safeParse(ctx.input.state);
      const saved =
        parsed.success &&
        parsed.data.scope === scope &&
        parsed.data.checkpoint <= now &&
        (!parsed.data.scan ||
          (parsed.data.scan.to >= parsed.data.checkpoint && parsed.data.scan.to <= now))
          ? parsed.data
          : undefined;
      if (ctx.input.state != null && !saved) {
        ctx.warn({
          reason: 'confluence_poll_state_reset',
          message: 'Restarting the recent page scan for this account.'
        });
      }
      const checkpoint = saved?.checkpoint ?? now;
      const from = checkpoint - OVERLAP_MS;
      const to = saved?.scan?.to ?? now;
      let cursor = saved?.scan?.cursor;
      const cursors = new Set<string>(cursor ? [cursor] : []);
      const seen = new Map((saved?.seen ?? []).map(({ key, at }) => [key, at]));
      const events: { payload: z.infer<typeof event>; idempotencyKey: string }[] = [];

      for (let i = 0; i < MAX_PAGES; i++) {
        const result = pageList.safeParse(
          await client.getPages({
            status: 'current',
            sort: '-modified-date',
            limit: 100,
            cursor
          })
        );
        if (!result.success)
          throw confluenceServiceError(
            'Confluence returned an invalid published page listing.'
          );
        for (const row of result.data.results) {
          const at = Date.parse(row.version.createdAt);
          if (at < from || at > to) continue;
          const payload: z.infer<typeof event> = {
            type: row.version.number === 1 ? 'page.published' : 'page.updated',
            cloudId,
            pageId: row.id,
            spaceId: row.spaceId,
            parentId: row.parentId ?? null,
            title: row.title,
            version: row.version.number,
            versionCreatedAt: row.version.createdAt,
            webPath: row._links?.webui
          };
          const idempotencyKey = eventId(payload);
          const key = seenEntryKey(idempotencyKey);
          if (seen.has(key)) continue;
          seen.set(key, at);
          // A scan that still ends at its checkpoint is the unfinished baseline.
          if (saved && saved.scan?.to !== saved.checkpoint)
            events.push({ payload, idempotencyKey });
        }
        // A whole page older than the overlap ends the descending recent-version scan.
        const rows = result.data.results;
        if (rows.length && rows.every(row => Date.parse(row.version.createdAt) < from)) {
          cursor = undefined;
          break;
        }
        cursor = getNextCursor(result.data._links?.next);
        assertNewPageToken(cursors, cursor, () =>
          confluenceServiceError('Confluence repeated a page cursor.')
        );
        if (!cursor) break;
      }
      if (cursor)
        ctx.warn({
          reason: 'confluence_poll_scan_partial',
          message: 'The next check will continue this page scan.'
        });
      return {
        events,
        updatedState: {
          scope,
          checkpoint: cursor ? checkpoint : to,
          scan: cursor ? { to, cursor } : undefined,
          seen: pruneSeenEntries(
            [...seen].map(([key, at]) => ({ key, at })),
            {
              cutoff: (cursor ? checkpoint : to) - OVERLAP_MS,
              maxEntries: MAX_SEEN,
              onOverflow: dropped =>
                ctx.warn({
                  reason: 'confluence_poll_seen_overflow',
                  message: `Discarded ${dropped} older page version entries; some versions may be reported again.`
                })
            }
          )
        }
      };
    }
  })
  .routingMatchers(async ctx => {
    const { cloudId, accountId } = await connect(ctx.auth);
    return [{ cloudId, accountId }];
  })
  .build();

export const pageTriggers = (
  [
    [
      'page_published',
      'Page Published',
      'page.published',
      'Observes the first published version of a page.'
    ],
    [
      'page_updated',
      'Page Updated',
      'page.updated',
      'Observes a newer published version of a page.'
    ]
  ] as const
).map(([key, name, type, description]) =>
  SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(pageEvents)
    .input(event)
    .output(output)
    .eventAttributes(['pageId', 'spaceId'])
    .matches(payload => event.safeParse(payload).data?.type === type)
    .map(async ({ input: { type, ...output } }) => ({
      type,
      id: eventId({ type, ...output }),
      output
    }))
    .build()
);
