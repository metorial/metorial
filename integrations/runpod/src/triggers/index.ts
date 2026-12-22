import { createHash } from 'node:crypto';
import {
  assertNewPageToken,
  createApiServiceError,
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { RunPodClient } from '../lib/client';
import { spec } from '../spec';

const id = z.string().min(1);
const date = z.string().datetime({ offset: true });
const ms = z.number().int().nonnegative();
const pagination = z
  .object({ nextCursor: id.nullable(), hasNextPage: z.boolean() })
  .refine(value => value.hasNextPage === (value.nextCursor !== null));
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
// Account lookups require a separate account:read grant; scope these polling
// checkpoints to the presented API key without requesting that permission.
const connection = (token: string) => ({ credentialId: digest(`runpod-trigger:${token}`) });
const route = async ({ auth }: { auth: { token: string } }) => [connection(auth.token)];
const pollError = (message: string) =>
  createApiServiceError(message, { reason: 'runpod_polling' });
const parse = parseWithServiceError;

const podStatus = z.enum([
  'PROVISIONING',
  'STARTING',
  'RUNNING',
  'EXITED',
  'ERROR',
  'TERMINATED'
]);
const pod = z.object({ id, name: z.string(), status: podStatus, createdAt: date });
const podsPage = z.object({ pods: z.array(pod).max(500), pagination });
const podState = z.object({
  activatedAt: ms,
  checkedAt: ms,
  sequence: ms,
  pods: z.array(z.tuple([id, podStatus])).max(5000)
});
const podOutput = z.object({
  podId: id,
  name: z.string(),
  status: podStatus,
  previousStatus: podStatus.nullable(),
  createdAt: date,
  observedAt: date
});
const podEvent = podOutput.extend({
  kind: z.enum(['created', 'status_changed']),
  eventId: id
});

export const pods = triggerGroup(spec, {
  key: 'pods',
  name: 'Pods',
  description: 'Watch new Pods and observed Pod status changes.',
  eventSchema: podEvent
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const state =
        ctx.input.state === null
          ? null
          : parse(podState, ctx.input.state, 'Invalid Runpod Pod checkpoint.');
      const client = new RunPodClient(ctx.auth);
      const now = Date.now();
      const observedAt = new Date(now).toISOString();
      const current = new Map<string, z.infer<typeof pod>>();
      const cursors = new Set<string>();
      let cursor: string | undefined;
      for (let i = 0; i < 10; i++) {
        const page = parse(
          podsPage,
          await client.listPodEventPage(cursor),
          'Runpod returned an invalid Pod page.'
        );
        for (const item of page.pods) {
          if (current.has(item.id))
            throw pollError('Runpod repeated a Pod within the same scan.');
          current.set(item.id, item);
        }
        if (!page.pagination.hasNextPage) {
          const activatedAt = state?.activatedAt ?? now;
          const sequence = state ? state.sequence + 1 : 0;
          const previous = new Map(state?.pods ?? []);
          // Allows for listing lag without replaying the history of another account.
          const createdSince = Math.max(activatedAt, (state?.checkedAt ?? now) - 3_600_000);
          const events: { payload: z.infer<typeof podEvent>; idempotencyKey: string }[] = [];
          for (const item of current.values()) {
            const previousStatus = previous.get(item.id) ?? null;
            const kind =
              !previousStatus && Date.parse(item.createdAt) >= createdSince
                ? 'created'
                : previousStatus && previousStatus !== item.status
                  ? 'status_changed'
                  : null;
            if (!state || !kind) continue;
            const eventId =
              kind === 'created'
                ? `${item.id}:created:${item.createdAt}`
                : `${item.id}:status:${sequence}:${item.status}`;
            const payload: z.infer<typeof podEvent> = {
              kind,
              eventId,
              podId: item.id,
              name: item.name,
              status: item.status,
              previousStatus,
              createdAt: item.createdAt,
              observedAt
            };
            events.push({ payload, idempotencyKey: eventId });
          }
          return {
            events,
            updatedState: {
              activatedAt,
              checkedAt: now,
              sequence,
              pods: [...current].map(([key, item]) => [key, item.status])
            }
          };
        }
        assertNewPageToken(cursors, page.pagination.nextCursor, () =>
          pollError('Runpod repeated a Pod cursor.')
        );
        cursor = page.pagination.nextCursor ?? undefined;
      }
      throw pollError(
        'The Runpod Pod scan exceeded its page budget; no partial snapshot was saved.'
      );
    }
  })
  .routingMatchers(route)
  .build();

export const podTriggers = (
  [
    ['created', 'Pod Created'],
    ['status_changed', 'Pod Status Changed']
  ] as const
).map(([kind, name]) =>
  SlateTrigger.create(spec, { key: `pod_${kind}`, name })
    .triggerGroup(pods)
    .input(podEvent)
    .output(podOutput)
    .eventAttributes(['podId', 'status', 'previousStatus'])
    .matches(payload => {
      const result = podEvent.safeParse(payload);
      return result.success && result.data.kind === kind;
    })
    .map(async ({ input: { kind: _kind, eventId, ...output } }) => ({
      type: `pod.${kind}`,
      id: eventId,
      output
    }))
    .build()
);

const queuedStatus = z.enum(['QUEUED', 'DEPLOYED', 'FAILED', 'EXPIRED', 'CANCELLED']);
const queuedRow = z.object({
  id,
  status: queuedStatus,
  name: z.string(),
  podId: id.nullable(),
  failureReason: z.string().nullable(),
  createdAt: date,
  resolvedAt: date.nullable()
});
const queuedPage = z.object({ queuedPods: z.array(queuedRow).max(500), pagination });
const queuedState = podState.omit({ sequence: true }).extend({
  pods: z.array(z.tuple([id, queuedStatus])).max(5000)
});
const queuedEvent = queuedRow.omit({ id: true }).extend({
  queuedPodId: id,
  status: z.enum(['DEPLOYED', 'FAILED', 'EXPIRED', 'CANCELLED'])
});
const queuedEventId = (input: z.infer<typeof queuedEvent>) =>
  `${input.queuedPodId}:${input.status}`;

export const queuedPods = triggerGroup(spec, {
  key: 'queued_pods',
  name: 'Queued Pods',
  description:
    'Watch deploy-when-available requests that deploy, fail, expire, or are cancelled.',
  eventSchema: queuedEvent
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const state =
        ctx.input.state === null
          ? null
          : parse(queuedState, ctx.input.state, 'Invalid Runpod queued Pod checkpoint.');
      const now = Date.now();
      const activatedAt = state?.activatedAt ?? now;
      const resolvedSince = Math.max(activatedAt, (state?.checkedAt ?? now) - 3_600_000);
      const client = new RunPodClient(ctx.auth);
      const previous = new Map(state?.pods ?? []);
      const current = new Map<string, z.infer<typeof queuedStatus>>();
      const cursors = new Set<string>();
      const events: { payload: z.infer<typeof queuedEvent>; idempotencyKey: string }[] = [];
      let cursor: string | undefined;
      for (let i = 0; i < 10; i++) {
        const page = parse(
          queuedPage,
          await client.listQueuedPodEventPage(cursor),
          'Runpod returned an invalid queued Pod page.'
        );
        for (const { id: queuedPodId, status, ...data } of page.queuedPods) {
          if (current.has(queuedPodId))
            throw pollError('Runpod repeated a queued Pod within the same scan.');
          current.set(queuedPodId, status);
          const prior = previous.get(queuedPodId);
          if (!state || status === 'QUEUED' || prior === status) continue;
          // Cancelled rows have no resolvedAt. An older cancellation is only
          // attributable to this watch if we previously observed it queued.
          const inWatch =
            prior === 'QUEUED' ||
            Date.parse(data.resolvedAt ?? data.createdAt) >= resolvedSince;
          if (!inWatch) continue;
          if (status === 'DEPLOYED' && !data.podId)
            throw pollError('Runpod did not identify the deployed Pod.');
          const payload = { queuedPodId, status, ...data };
          events.push({ payload, idempotencyKey: queuedEventId(payload) });
        }
        if (!page.pagination.hasNextPage) {
          return { events, updatedState: { activatedAt, checkedAt: now, pods: [...current] } };
        }
        assertNewPageToken(cursors, page.pagination.nextCursor, () =>
          pollError('Runpod repeated a queued Pod cursor.')
        );
        cursor = page.pagination.nextCursor ?? undefined;
      }
      throw pollError(
        'The Runpod queued Pod scan exceeded its page budget; no partial snapshot was saved.'
      );
    }
  })
  .routingMatchers(route)
  .build();

export const queuedPodResolved = SlateTrigger.create(spec, {
  key: 'queued_pod_resolved',
  name: 'Queued Pod Resolved'
})
  .triggerGroup(queuedPods)
  .input(queuedEvent)
  .output(queuedEvent)
  .eventAttributes(['queuedPodId', 'podId', 'status', 'failureReason'])
  .matches(payload => queuedEvent.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'queued_pod.resolved',
    id: queuedEventId(input),
    output: input
  }))
  .build();

const auditOutput = z.object({
  actorId: id.nullable(),
  resourceType: z.string(),
  resourceId: z.string(),
  action: id,
  timestamp: date
});
const auditRow = auditOutput.extend({
  email: z.string().nullable(),
  value: z.string().nullable()
});
const auditPage = z.object({ auditLogs: z.array(auditRow).max(200), pagination });
const auditEvent = auditOutput.extend({ eventId: id });
const auditSeenLimit = 5000;
const auditCheckpoint = z.object({
  activatedAt: ms,
  through: ms,
  recheckFrom: ms.optional(),
  active: z.object({ from: ms, to: ms, cursor: id }).nullish(),
  seen: z.array(seenEntrySchema).max(auditSeenLimit)
});
const minute = 60_000;
const overlap = 15 * minute;

export const auditLogs = triggerGroup(spec, {
  key: 'audit_logs',
  name: 'Account Audit Logs',
  description: 'Watch audited Runpod account actions when audit log access is available.',
  eventSchema: auditEvent
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      if (ctx.input.state === null) {
        const activatedAt = Date.now();
        return {
          events: [],
          updatedState: { activatedAt, through: activatedAt, seen: [] }
        };
      }
      const state = parse(
        auditCheckpoint,
        ctx.input.state,
        'Invalid Runpod audit checkpoint.'
      );
      if (state.through < state.activatedAt) {
        throw pollError('The audit checkpoint does not match the Runpod connection.');
      }
      const from = state.recheckFrom ?? Math.max(state.activatedAt, state.through - overlap);
      const maxTo = state.through + 60 * minute;
      const to = state.active?.to ?? Math.min(Date.now() - minute, maxTo);
      if (
        from < state.activatedAt ||
        from > state.through ||
        (state.active && (state.active.from !== from || to <= state.through || to > maxTo))
      ) {
        throw pollError('Invalid Runpod audit scan bounds.');
      }
      if (to <= state.through) return { events: [] };
      const start = new Date(from).toISOString();
      const end = new Date(to).toISOString();
      const client = new RunPodClient(ctx.auth);
      const seen = new Map(state.seen.map(entry => [entry.key, entry]));
      const events: { payload: z.infer<typeof auditEvent>; idempotencyKey: string }[] = [];
      let cursor = state.active?.cursor ?? null;
      const cursors = new Set(cursor === null ? [] : [cursor]);
      for (let i = 0; i < 10; i++) {
        const page = parse(
          auditPage,
          await client.listAuditEventPage(start, end, cursor ?? undefined),
          'Runpod returned an invalid audit log page.'
        );
        for (const { email, value, ...action } of page.auditLogs) {
          const at = Date.parse(action.timestamp);
          if (at < from || at > to)
            throw pollError('Runpod returned an audit action outside the requested window.');
          const eventId = digest(
            JSON.stringify([
              action.timestamp,
              action.actorId,
              email,
              action.resourceType,
              action.resourceId,
              action.action,
              value
            ])
          );
          const key = seenEntryKey(eventId);
          if (seen.has(key)) continue;
          seen.set(key, { key, at });
          events.push({ payload: { ...action, eventId }, idempotencyKey: eventId });
        }
        cursor = page.pagination.nextCursor;
        if (cursor === null) break;
        assertNewPageToken(cursors, cursor, () =>
          pollError('Runpod repeated an audit cursor.')
        );
      }
      // Recheck the new portion of a multi-poll window for arrivals behind its cursor.
      const cutoff = Math.max(state.activatedAt, to - overlap);
      const recheckFrom =
        cursor === null ? Math.min(cutoff, state.active ? state.through : to) : from;
      return {
        events,
        updatedState: {
          ...state,
          through: cursor === null ? to : state.through,
          recheckFrom,
          active: cursor === null ? null : { from, to, cursor },
          seen: pruneSeenEntries(seen.values(), {
            cutoff: recheckFrom,
            maxEntries: auditSeenLimit,
            onOverflow: () => ctx.warn('runpod_audit_dedup_limit')
          })
        }
      };
    }
  })
  .routingMatchers(route)
  .build();

export const auditActionRecorded = SlateTrigger.create(spec, {
  key: 'audit_action_recorded',
  name: 'Audit Action Recorded'
})
  .triggerGroup(auditLogs)
  .input(auditEvent)
  .output(auditOutput)
  .eventAttributes(['resourceType', 'resourceId', 'actorId', 'action'])
  .matches(payload => auditEvent.safeParse(payload).success)
  .map(async ({ input: { eventId, ...output } }) => ({
    type: 'audit.action_recorded',
    id: eventId,
    output
  }))
  .build();
