import { createHash } from 'node:crypto';
import {
  allOf,
  getUpstreamErrorStatus,
  pruneSeenEntries,
  rememberPageToken,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { GongClient } from '../lib/client';
import { gongServiceError, isGongCursorError } from '../lib/errors';
import { spec } from '../spec';

let intervalSeconds = 15 * 60;
let historyMs = 6 * 60 * 60 * 1000;
let snapshotMaxAgeMs = 5 * 60 * 60 * 1000;
// Gong's default company-wide burst limit is three requests per second.
let pageBudget = 3;
let gongId = z.string().regex(/^\d{1,20}$/);
let callSchema = z.object({
  id: gongId,
  workspaceId: gongId.nullish(),
  title: z.string().nullish(),
  url: z.string().nullish(),
  scheduled: z.string().nullish(),
  started: z.string().nullish(),
  duration: z.number().nonnegative().nullish(),
  primaryUserId: gongId.nullish(),
  direction: z.string().nullish()
});
let cursorSchema = z.string().min(1).max(4096);
let pageSchema = z.object({
  calls: z.array(callSchema).max(100),
  records: z.object({ cursor: cursorSchema.nullish() })
});
let epochMs = z.number().int().nonnegative().max(8.64e15);
let pendingSchema = z
  .object({
    from: epochMs,
    to: epochMs,
    cursor: cursorSchema,
    cursorHashes: z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(64)
  })
  .refine(value => value.from < value.to && value.to - value.from <= historyMs);
let stateSchema = z.object({
  version: z.literal(1),
  activeSince: epochMs,
  pending: pendingSchema.optional(),
  seen: z.array(seenEntrySchema).optional()
});
let cursorHash = (cursor: string) => createHash('sha256').update(cursor).digest('hex');
let workspaceListSchema = z.object({ workspaces: z.array(z.object({ id: gongId })) });

export let gongCallEvents = triggerGroup(spec, {
  key: 'call_events',
  name: 'Gong Call Events',
  description: 'Watch for recorded calls that become available to your Gong connection.',
  eventSchema: callSchema
})
  .polling({
    intervalSeconds,
    pollEvents: async ctx => {
      let now = Date.now();
      let saved = stateSchema.safeParse(ctx.input.state);
      if (ctx.input.state != null && !saved.success) {
        throw gongServiceError('The saved Gong call polling checkpoint is invalid.');
      }
      let activeSince = saved.success
        ? Math.min(saved.data.activeSince, now)
        : now - intervalSeconds * 1000;
      let pending = saved.success ? saved.data.pending : undefined;
      if (pending && (pending.to > now || now - pending.to >= snapshotMaxAgeMs)) {
        ctx.warn('gong_call_poll_snapshot_expired');
        pending = undefined;
      }
      let seen = (saved.success && saved.data.seen) || [];
      let from = pending?.from ?? Math.max(activeSince, now - historyMs);
      let to = pending?.to ?? now;
      if (from >= to) return { events: [], updatedState: { version: 1, activeSince } };
      let cursor = pending?.cursor;
      let hashes = new Set(pending?.cursorHashes);
      let client = new GongClient(ctx.auth);
      let calls = new Map<string, z.infer<typeof callSchema>>();
      for (let page = 0; page < pageBudget; page++) {
        let response: unknown;
        try {
          response = await client.listCalls({
            fromDateTime: new Date(from).toISOString(),
            toDateTime: new Date(to).toISOString(),
            cursor
          });
        } catch (error) {
          let status = getUpstreamErrorStatus(error);
          // Gong returns 404 when no calls match the request.
          if (status === 404) {
            cursor = undefined;
            break;
          }
          // A saved opaque cursor can expire between polls. Restart the recent window on the
          // next tick; overlap and stable event IDs cover rows read before it expired.
          if (cursor && isGongCursorError(error)) {
            ctx.warn('gong_call_poll_cursor_expired');
            cursor = undefined;
            break;
          }
          throw error;
        }
        let parsed = pageSchema.safeParse(response);
        if (!parsed.success)
          throw gongServiceError('Gong returned an invalid call list page.');
        for (let call of parsed.data.calls) calls.set(call.id, call);
        cursor = parsed.data.records.cursor ?? undefined;
        if (!cursor) break;
        if (!rememberPageToken(hashes, cursorHash(cursor))) {
          throw gongServiceError('Gong repeated a call list page cursor.');
        }
      }
      if (cursor && hashes.size > 64) {
        ctx.warn('gong_call_poll_cursor_limit');
        throw gongServiceError(
          'Gong returned too many call list pages for one polling window.'
        );
      }
      // Windows overlap, so leave out calls that an earlier poll already returned.
      let known = new Set(seen.map(entry => entry.key));
      let fresh = [...calls.values()].filter(call => !known.has(seenEntryKey(call.id)));
      return {
        events: fresh.map(payload => ({ payload, idempotencyKey: payload.id })),
        updatedState: {
          version: 1,
          activeSince,
          seen: pruneSeenEntries(
            [...seen, ...fresh.map(call => ({ key: seenEntryKey(call.id), at: now }))],
            { cutoff: now - historyMs - snapshotMaxAgeMs, maxEntries: 5000 }
          ),
          ...(cursor ? { pending: { from, to, cursor, cursorHashes: [...hashes] } } : {})
        }
      };
    }
  })
  .routingMatchers(async ctx => {
    let response: unknown = await new GongClient(ctx.auth).listWorkspaces();
    let parsed = workspaceListSchema.safeParse(response);
    if (!parsed.success) throw gongServiceError('Gong did not return valid workspace IDs.');
    return [...new Set(parsed.data.workspaces.map(workspace => workspace.id))].map(
      workspaceId => ({ workspaceId })
    );
  })
  .build();

export let callRecordingAvailable = SlateTrigger.create(spec, {
  key: 'call_recording_available',
  name: 'Call Recording Available',
  description:
    'A recorded call appears in the Gong account. Transcripts and analysis may not be ready yet.'
})
  .scopes(allOf('api:calls:read:basic', 'api:workspaces:read'))
  .triggerGroup(gongCallEvents)
  .input(callSchema)
  .output(callSchema.omit({ id: true }).extend({ callId: gongId }))
  .eventAttributes(['callId', 'workspaceId', 'primaryUserId', 'direction'])
  .matches(payload => callSchema.safeParse(payload).success)
  .map(async ({ input: { id, ...call } }) => ({
    type: 'call.recording_available',
    id,
    output: { callId: id, ...call }
  }))
  .build();
