import { createHash } from 'node:crypto';
import {
  assertNewPageToken,
  createApiServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { currentChatSchema, V0CurrentClient } from '../lib/v2-client';
import { spec } from '../spec';

const intervalSeconds = 900;
const overlapMs = intervalSeconds * 1000;
const maxPages = 10;
const pageSize = 100;
const maxSeen = maxPages * pageSize;
const chat = currentChatSchema
  .pick({ title: true, privacy: true, authorId: true, vercelProjectId: true })
  .extend({ chatId: z.string().min(1), createdAt: z.iso.datetime({ offset: true }) });
const event = chat.extend({ type: z.literal('chat.created') });
const pageToken = z.string().refine(token => token.trim().length > 0);
const timestamp = z.number().int().nonnegative();
const checkpoint = z
  .object({
    checkedAt: timestamp,
    overlapFrom: timestamp.optional(),
    seen: z.array(seenEntrySchema).max(maxSeen),
    scan: z
      .object({
        through: timestamp,
        nextOverlapFrom: timestamp.optional(),
        cursors: z
          .array(pageToken)
          .min(1)
          .max(maxPages)
          .refine(tokens => new Set(tokens).size === tokens.length)
      })
      .optional()
  })
  .refine(
    ({ checkedAt, overlapFrom, scan }) =>
      (overlapFrom ?? 0) <= checkedAt + 1 &&
      (!scan || (scan.through >= checkedAt && (scan.nextOverlapFrom ?? 0) <= scan.through + 1))
  );
const identity = (token: string) => ({
  credentialScope: createHash('sha256').update(token).digest('base64url')
});

export const chatEvents = triggerGroup(spec, {
  key: 'chat_events',
  name: 'Chat Events',
  description: 'Watch for newly created v0 chats visible to your API key.',
  eventSchema: event
})
  .routingMatchers(async ctx => [identity(ctx.auth.token)])
  .polling({
    intervalSeconds,
    pollEvents: async ctx => {
      const state = checkpoint.nullish().safeParse(ctx.input.state);
      if (!state.success) {
        throw createApiServiceError('The saved v0 chat checkpoint is invalid.');
      }
      const now = Date.now();
      const checkedAt = state.data?.checkedAt ?? now;
      const scan = state.data?.scan;
      const through = scan?.through ?? now;
      if (through > now) return { events: [] };
      const overlapFrom = state.data?.overlapFrom ?? 0;
      const from = Math.max(checkedAt - overlapMs, overlapFrom);
      const client = new V0CurrentClient(ctx.auth.token);
      const seen = new Map(state.data?.seen.map(entry => [entry.key, entry]));
      const cursors = new Set(scan?.cursors);
      const events: { payload: z.infer<typeof event>; idempotencyKey: string }[] = [];
      let cursor = scan?.cursors.at(-1);
      let complete = false;

      for (let page = 0; page < maxPages; page++) {
        const result = await client.list({
          cursor,
          limit: pageSize,
          orderBy: 'createdAt',
          orderDirection: 'desc'
        });
        let crossedBoundary = false;
        for (const row of result.chats) {
          const parsed = event.safeParse({ ...row, type: 'chat.created', chatId: row.id });
          if (!parsed.success) throw createApiServiceError('v0 returned an invalid chat row.');
          const at = Date.parse(parsed.data.createdAt);
          if (at < from) {
            crossedBoundary = true;
            continue;
          }
          if (at > through) continue;
          const idempotencyKey = parsed.data.chatId;
          const key = seenEntryKey(idempotencyKey);
          if (seen.has(key)) continue;
          seen.set(key, { key, at });
          events.push({ payload: parsed.data, idempotencyKey });
        }
        if (result.cursor === null || crossedBoundary) {
          complete = true;
          break;
        }
        if (!pageToken.safeParse(result.cursor).success)
          throw createApiServiceError('v0 returned an invalid chat cursor.');
        assertNewPageToken(cursors, result.cursor, () =>
          createApiServiceError('v0 repeated a chat cursor.')
        );
        cursor = result.cursor;
      }

      // Commit each batch, but advance the completed window only after reaching its end.
      const completedThrough = complete ? through : checkedAt;
      const recent = pruneSeenEntries(seen.values(), {
        cutoff: Math.max(from, completedThrough - overlapMs),
        maxEntries: maxSeen + 1
      });
      const evicted = recent[maxSeen];
      const deferredFloor = Math.max(overlapFrom, scan?.nextOverlapFrom ?? 0);
      // Retire that entire timestamp from future overlap reads, even if some IDs fit.
      // Keep reading the original window until the current cursor scan is complete.
      const nextOverlapFrom = Math.max(deferredFloor, evicted ? evicted.at + 1 : 0);
      if (nextOverlapFrom > deferredFloor) ctx.warn('v0_chat_poll_overlap_reduced');
      return {
        events,
        updatedState: {
          checkedAt: completedThrough,
          overlapFrom: complete ? nextOverlapFrom : overlapFrom,
          seen: complete
            ? recent.filter(entry => entry.at >= nextOverlapFrom)
            : recent.slice(0, maxSeen),
          ...(!complete && {
            scan: { through, nextOverlapFrom, cursors: [...cursors].slice(-maxPages) }
          })
        }
      };
    }
  })
  .build();

export const chatCreated = SlateTrigger.create(spec, {
  key: 'chat_created',
  name: 'Chat Created',
  description: 'A chat was created and is visible to your v0 API key.'
})
  .triggerGroup(chatEvents)
  .input(event)
  .output(chat)
  .eventAttributes(['chatId', 'authorId', 'privacy', 'vercelProjectId'])
  .matches(value => event.safeParse(value).success)
  .map(async ({ input: { type, ...output } }) => ({ type, id: output.chatId, output }))
  .build();
