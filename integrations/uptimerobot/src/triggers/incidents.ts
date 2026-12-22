import { createHash } from 'node:crypto';
import {
  assertNewPageToken,
  createApiServiceError,
  getUpstreamErrorStatus,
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

const time = z.number().int().nonnegative();
const overlap = 30 * 60_000;
const pageBudget = 5;
const cursorHistoryLimit = 50;
const seenLimit = 4000;
const scanSchema = z.object({
  until: time,
  cursors: z.array(z.string().regex(/^[A-Za-z0-9_-]+$/)).max(cursorHistoryLimit)
});
const stateSchema = z
  .object({
    account: z.string(),
    through: time,
    started: time.optional(),
    seen: z.array(seenEntrySchema).max(seenLimit).default([]),
    scan: scanSchema.optional()
  })
  .refine(
    value =>
      (value.started === undefined || value.started <= value.through) &&
      (!value.scan || value.scan.until > value.through)
  );
const eventSchema = z.object({
  incidentId: z.string().min(1),
  monitorId: z.number().int().positive(),
  monitorName: z.string().nullable(),
  phase: z.enum(['started', 'resolved']),
  changedAt: z.iso.datetime(),
  startedAt: z.iso.datetime(),
  reason: z.string()
});
const weekMs = 7 * 24 * 60 * 60 * 1000;
const account = (token: string) => createHash('sha256').update(token).digest('hex');
const id = (event: z.infer<typeof eventSchema>) =>
  `uptimerobot:${event.incidentId}:${event.phase}`;
const timestamp = (value: string | number) => {
  const parsed =
    typeof value === 'string'
      ? Date.parse(value)
      : value < 100_000_000_000
        ? value * 1000
        : value;
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 8.64e15)
    throw createApiServiceError('UptimeRobot returned an invalid incident timestamp.');
  return parsed;
};

export const incidentEvents = triggerGroup(spec, {
  key: 'incident_events',
  name: 'Incident Events',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      if (ctx.auth.apiVersion !== 'v3') return { events: [] };
      const owner = account(ctx.auth.token);
      const now = Date.now();
      const settledThrough = now - 60_000;
      const previous =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'UptimeRobot polling checkpoint is invalid.'
            );
      if (!previous || previous.account !== owner)
        return {
          events: [],
          updatedState: {
            account: owner,
            through: now,
            started: now,
            seen: []
          }
        };
      const scan = previous.scan ?? { until: settledThrough, cursors: [] };
      if (scan.until <= previous.through) return { events: [] };
      // Old checkpoints did not store seen IDs. Use their watermark as an activation floor.
      const started = previous.started ?? previous.through;
      const since = Math.max(started + 1, previous.through - overlap);
      const client = new Client(ctx.auth);
      const started_after = new Date(Math.max(0, since - weekMs - 1000)).toISOString();
      const started_before = new Date(scan.until + 1000).toISOString();
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      const seen = new Map(previous.seen.map(entry => [entry.key, entry]));
      const cursors = new Set(scan.cursors);
      let cursor = scan.cursors.at(-1);
      let complete = false;
      for (let pageNumber = 0; pageNumber < pageBudget; pageNumber++) {
        let page: Awaited<ReturnType<Client['listIncidents']>>;
        try {
          page = await client.listIncidents({
            started_after,
            started_before,
            cursor,
            limit: 200
          });
        } catch (error) {
          // A stale saved cursor needs a new scan of the same window, not a new watermark.
          if (pageNumber === 0 && cursor && getUpstreamErrorStatus(error) === 400) {
            ctx.warn('uptimerobot_incident_cursor_reset');
            return {
              events: [],
              updatedState: { ...previous, started, scan: { until: scan.until, cursors: [] } }
            };
          }
          throw error;
        }
        for (const incident of page.incidents) {
          if (!incident.id)
            throw createApiServiceError('UptimeRobot returned an incident without an ID.');
          const startedAt = timestamp(incident.startedAt);
          const resolvedAt =
            incident.resolvedAt === null ? null : timestamp(incident.resolvedAt);
          for (const [phase, changedAt] of [
            ['started', startedAt],
            ['resolved', resolvedAt]
          ] as const) {
            if (changedAt === null || changedAt < since || changedAt > scan.until) continue;
            const event = {
              incidentId: incident.id,
              monitorId: incident.monitor.id,
              monitorName: incident.monitor.friendlyName,
              phase,
              changedAt: new Date(changedAt).toISOString(),
              startedAt: new Date(startedAt).toISOString(),
              reason: incident.reason
            };
            const idempotencyKey = id(event);
            const key = seenEntryKey(idempotencyKey);
            if (seen.has(key)) continue;
            seen.set(key, { key, at: changedAt });
            events.push({ payload: event, idempotencyKey });
          }
        }
        if (page.nextCursor === null) {
          complete = true;
          break;
        }
        assertNewPageToken(cursors, page.nextCursor, () =>
          createApiServiceError('UptimeRobot repeated an incident page cursor.')
        );
        cursor = page.nextCursor;
      }
      const through = complete ? scan.until : previous.through;
      return {
        events: events.sort(
          (a, b) =>
            a.payload.changedAt.localeCompare(b.payload.changedAt) ||
            a.idempotencyKey.localeCompare(b.idempotencyKey)
        ),
        updatedState: {
          account: owner,
          through,
          started,
          seen: pruneSeenEntries(seen.values(), {
            cutoff: through - overlap,
            maxEntries: seenLimit,
            onOverflow: dropped => ctx.warn(`uptimerobot_incident_dedup_limit: ${dropped}`)
          }),
          ...(!complete && {
            scan: { until: scan.until, cursors: [...cursors].slice(-cursorHistoryLimit) }
          })
        }
      };
    }
  })
  .routingMatchers(async ({ auth }) =>
    auth.apiVersion === 'v3' ? [{ account: account(auth.token) }] : []
  )
  .build();

const make = (phase: 'started' | 'resolved', key: string, name: string, description: string) =>
  SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(incidentEvents)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['incidentId', 'monitorId', 'phase'])
    .matches(value => {
      const parsed = eventSchema.safeParse(value);
      return parsed.success && parsed.data.phase === phase;
    })
    .map(async ({ input }) => ({ type: `incident.${phase}`, id: id(input), output: input }))
    .build();

export const incidentStarted = make(
  'started',
  'incident_started',
  'Incident Started',
  'Runs when UptimeRobot records that a monitor incident began.'
);
export const incidentResolved = make(
  'resolved',
  'incident_resolved',
  'Incident Resolved',
  'Runs when UptimeRobot records that a monitor incident ended.'
);
