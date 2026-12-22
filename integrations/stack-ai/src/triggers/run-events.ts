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
import { createClient } from '../lib/client';
import { spec } from '../spec';

const intervalSeconds = 900;
const overlapMs = intervalSeconds * 1000;
const maxRunAgeMs = 24 * 60 * 60 * 1000;
const maxPages = 10;
const maxSeen = 2000;
const terminal = z.enum(['succeeded', 'failed', 'cancelled']);
const output = z.object({
  runId: z.uuid(),
  projectId: z.string().optional(),
  status: terminal,
  createdAt: z.iso.datetime({ offset: true }),
  completedAt: z.iso.datetime({ offset: true }),
  runType: z.string().optional()
});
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
  credentialScope: createHash('sha256').update(token.trim()).digest('base64url')
});
const eventType = (status: z.infer<typeof terminal>) => `run.${status}`;

export const runEvents = triggerGroup(spec, {
  key: 'run_events',
  name: 'Run Events',
  description: 'Watch for completed, failed, and cancelled Stack AI workflow runs.',
  eventSchema: output
})
  .routingMatchers(async ctx => [identity(ctx.auth.token)])
  .polling({
    intervalSeconds,
    pollEvents: async ctx => {
      if (!ctx.auth.token.trim().startsWith('sk_')) {
        throw createApiServiceError(
          'Connect with a Stack AI personal API key that has analytics.read to watch runs.'
        );
      }
      const state = checkpoint.nullish().safeParse(ctx.input.state);
      if (!state.success) {
        throw createApiServiceError('The saved Stack AI run checkpoint is invalid.');
      }
      const now = Date.now();
      const checkedAt = state.data?.checkedAt ?? now;
      const scan = state.data?.scan;
      const through = scan?.through ?? now;
      if (through > now) return { events: [] };
      const overlapFrom = state.data?.overlapFrom ?? 0;
      const from = Math.max(checkedAt - overlapMs, overlapFrom);
      // The listing only filters by creation time, so include runs that began before the completion window.
      const createdFrom = new Date(from - maxRunAgeMs).toISOString();
      const createdThrough = new Date(through).toISOString();
      const client = createClient(ctx);
      const seen = new Map(state.data?.seen.map(entry => [entry.key, entry]));
      const cursors = new Set(scan?.cursors);
      const events: { payload: z.infer<typeof output>; idempotencyKey: string }[] = [];
      let cursor = scan?.cursors.at(-1);
      let complete = false;

      for (let page = 0; page < maxPages; page++) {
        const result = await client.listRuns({ createdFrom, createdThrough, cursor });
        for (const row of result.data) {
          const status = terminal.safeParse(row.status);
          if (!status.success || !row.completed_at) continue;
          const at = Date.parse(row.completed_at);
          const age = at - Date.parse(row.created_at);
          if (at < from || at > through || age < 0 || age > maxRunAgeMs) continue;
          const idempotencyKey = row.run_id;
          const key = seenEntryKey(idempotencyKey);
          if (seen.has(key)) continue;
          seen.set(key, { key, at });
          events.push({
            idempotencyKey,
            payload: {
              runId: row.run_id,
              projectId: row.project_id ?? undefined,
              status: status.data,
              createdAt: row.created_at,
              completedAt: row.completed_at,
              runType: row.run_type ?? undefined
            }
          });
        }
        if (result.next_cursor == null) {
          complete = true;
          break;
        }
        if (!pageToken.safeParse(result.next_cursor).success)
          throw createApiServiceError('Stack AI returned an invalid run cursor.');
        assertNewPageToken(cursors, result.next_cursor, () =>
          createApiServiceError('Stack AI repeated a run cursor.')
        );
        cursor = result.next_cursor;
      }

      // Stack AI requires unchanged creation filters when following a cursor.
      const completedThrough = complete ? through : checkedAt;
      const recent = pruneSeenEntries(seen.values(), {
        cutoff: Math.max(from, completedThrough - overlapMs),
        maxEntries: maxSeen + 1
      });
      const evicted = recent[maxSeen];
      const deferredFloor = Math.max(overlapFrom, scan?.nextOverlapFrom ?? 0);
      // Retire that entire completion timestamp from future overlap reads, even if some IDs fit.
      // The current scan must still read all completions within its original creation filters.
      const nextOverlapFrom = Math.max(deferredFloor, evicted ? evicted.at + 1 : 0);
      if (nextOverlapFrom > deferredFloor)
        ctx.warn({
          message:
            'Stack AI run polling shortened its overlap after reaching the event cache limit.',
          reason: 'stack_ai_run_poll_seen_limit'
        });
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

export const runFinished = SlateTrigger.create(spec, {
  key: 'run_finished',
  name: 'Run Finished',
  description: 'A Stack AI workflow run succeeded, failed, or was cancelled.'
})
  .triggerGroup(runEvents)
  .input(output)
  .output(output)
  .eventAttributes(['runId', 'projectId', 'status', 'runType'])
  .matches(value => output.safeParse(value).success)
  .map(async ctx => ({
    type: eventType(ctx.input.status),
    id: ctx.input.runId,
    output: ctx.input
  }))
  .build();
