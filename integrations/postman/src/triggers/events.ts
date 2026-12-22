import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const id = z.string().min(1);
const timestamp = z.iso.datetime({ offset: true });
const userId = z.number().int().positive();
const teamId = z.number().int().positive();
const who = z.object({ user: z.object({ id: userId }) });
const auditProfile = z.object({
  user: z.object({ id: userId, teamId: z.number().int().nonnegative().optional() })
});
const auditIdentity = z.object({ userId, teamId });
const auditEvent = z.looseObject({
  id: z.number().int().nonnegative(),
  action: id,
  timestamp,
  message: z.string().optional(),
  data: z.looseObject({ team: z.looseObject({ id: teamId.optional() }).optional() }).optional()
});
const auditOutput = auditEvent.extend({ teamId: teamId.optional() });
const auditPage = z.object({
  trails: z.array(auditEvent),
  nextCursor: z.union([id, z.number().int().nonnegative()]).nullish()
});
const overlap = 30 * 60_000;
const retention = 180 * 24 * 60 * 60_000;
const auditState = auditIdentity.extend({
  startedAt: z.number().int().nonnegative(),
  through: z.number().int().nonnegative(),
  seen: z.array(z.object({ id: z.number().int().nonnegative(), time: z.number().int() }))
});
const getUserId = async (client: Client) =>
  parseWithServiceError(
    who,
    await client.getAuthenticatedUser(),
    'Postman returned an invalid user.'
  ).user.id;
const getAuditIdentity = async (client: Client) => {
  const { user } = parseWithServiceError(
    auditProfile,
    await client.getAuthenticatedUser(),
    'Postman returned an invalid audit user or team.'
  );
  // Postman returns zero when the authenticated user has no team.
  if (!user.teamId) {
    throw createApiServiceError('A Postman team is required to watch team audit events.');
  }
  return { userId: user.id, teamId: user.teamId };
};

export const auditEvents = triggerGroup(spec, {
  key: 'team_audit_events',
  name: 'Team Audit Events',
  eventSchema: auditEvent
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const client = new Client(ctx.auth);
      const identity = await getAuditIdentity(client);
      const now = Date.now();
      const old =
        ctx.input.state === null
          ? null
          : parseWithServiceError(
              auditState,
              ctx.input.state,
              'Invalid Postman audit checkpoint.'
            );
      if (old && old.userId !== identity.userId) {
        throw createApiServiceError(
          'The Postman audit checkpoint belongs to a different user.'
        );
      }
      if (old && old.teamId !== identity.teamId) {
        throw createApiServiceError(
          'The Postman audit checkpoint belongs to a different team.'
        );
      }
      if (old && (old.through > now || now - old.through > retention - overlap)) {
        throw createApiServiceError(
          'The Postman audit checkpoint is outside the available history.'
        );
      }
      const floor = old ? Math.max(old.startedAt, old.through - overlap) : now;
      // The API accepts dates only. Query the previous UTC date as well, so
      // an exclusive provider date bound cannot hide the watch window.
      const since = new Date(floor - 86_400_000).toISOString().slice(0, 10);
      const seen = new Map(old?.seen.map(entry => [entry.id, entry.time]));
      const events: { payload: z.infer<typeof auditEvent>; idempotencyKey: string }[] = [];
      const cursors = new Set<string>();
      let cursor: string | undefined;
      for (let page = 0; page < 10; page++) {
        const batch = parseWithServiceError(
          auditPage,
          await client.listAuditEvents({ since, cursor }),
          'Postman returned an invalid audit log page.'
        );
        for (const event of batch.trails) {
          const time = Date.parse(event.timestamp);
          if (!old || time < floor || time > now || seen.has(event.id)) continue;
          seen.set(event.id, time);
          events.push({ payload: event, idempotencyKey: String(event.id) });
        }
        // Descending API order lets a fully older page end this scan.
        if (
          !old ||
          batch.nextCursor == null ||
          batch.trails.some(event => Date.parse(event.timestamp) < floor)
        ) {
          return {
            events: events.reverse(),
            updatedState: {
              ...identity,
              startedAt: old?.startedAt ?? now,
              through: now,
              seen: [...seen]
                .filter(([, time]) => time >= now - overlap)
                .map(([id, time]) => ({ id, time }))
            }
          };
        }
        cursor = String(batch.nextCursor);
        if (cursors.has(cursor))
          throw createApiServiceError('Postman repeated an audit log cursor.');
        cursors.add(cursor);
      }
      throw createApiServiceError(
        'Postman audit history exceeds 3,000 rows in one polling window.'
      );
    }
  })
  .routingMatchers(async ctx => [await getAuditIdentity(new Client(ctx.auth))])
  .build();

export const auditEventRecorded = SlateTrigger.create(spec, {
  key: 'audit_event_recorded',
  name: 'Audit Event Recorded'
})
  .triggerGroup(auditEvents)
  .input(auditEvent)
  .output(auditOutput)
  .eventAttributes(['action', 'teamId'])
  .matches(payload => auditEvent.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'audit.event.recorded',
    id: String(input.id),
    output: { ...input, teamId: input.data?.team?.id }
  }))
  .build();

const monitorSelection = z.object({
  monitorId: id.describe('Monitor ID. Use manage_monitor with action list to find it.')
});
const monitorEvent = z.object({
  monitorId: id,
  monitorName: z.string().optional(),
  collectionUid: id.optional(),
  environmentUid: id.optional(),
  run: z.looseObject({ status: id, startedAt: timestamp.optional(), finishedAt: timestamp })
});
const monitorResult = z.object({
  id,
  uid: id.optional(),
  name: z.string().optional(),
  collectionUid: id.optional(),
  environmentUid: id.optional(),
  lastRun: z
    .looseObject({
      status: id.optional(),
      startedAt: timestamp.nullish(),
      finishedAt: timestamp.nullish()
    })
    .nullish()
});
const monitorState = z.object({
  userId,
  monitorId: id,
  through: z.number().int().nonnegative()
});

export const monitorEvents = triggerGroup(spec, {
  key: 'monitor_runs',
  name: 'Monitor Runs',
  eventSchema: monitorEvent,
  selectionSchema: monitorSelection
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const selected = parseWithServiceError(
        monitorSelection,
        ctx.input.selection,
        'Choose a Postman monitor to watch.'
      );
      const client = new Client(ctx.auth);
      const user = await getUserId(client);
      const monitor = parseWithServiceError(
        monitorResult,
        await client.getMonitor(selected.monitorId),
        'Postman returned an invalid monitor.'
      );
      if (selected.monitorId !== monitor.id && selected.monitorId !== monitor.uid) {
        throw createApiServiceError(
          'Postman returned a different monitor than the one selected.'
        );
      }
      const old =
        ctx.input.state === null
          ? null
          : parseWithServiceError(
              monitorState,
              ctx.input.state,
              'Invalid Postman monitor checkpoint.'
            );
      if (old && (old.userId !== user || old.monitorId !== monitor.id)) {
        throw createApiServiceError(
          'The saved Postman run checkpoint belongs to a different monitor or user.'
        );
      }
      if (!old) {
        return {
          events: [],
          updatedState: { userId: user, monitorId: monitor.id, through: Date.now() }
        };
      }
      const latest = monitor.lastRun;
      if (!latest?.status || !latest.finishedAt) return { events: [] };
      const time = Date.parse(latest.finishedAt);
      if (time <= old.through) return { events: [] };
      const payload = {
        monitorId: monitor.id,
        monitorName: monitor.name,
        collectionUid: monitor.collectionUid,
        environmentUid: monitor.environmentUid,
        run: {
          ...latest,
          status: latest.status,
          startedAt: latest.startedAt ?? undefined,
          finishedAt: latest.finishedAt
        }
      };
      return {
        events: [{ payload, idempotencyKey: `${monitor.id}:${latest.finishedAt}` }],
        updatedState: { ...old, through: time }
      };
    }
  })
  .routingMatchers(async ctx => [{ userId: await getUserId(new Client(ctx.auth)) }])
  .build();

export const monitorRunCompleted = SlateTrigger.create(spec, {
  key: 'monitor_run_completed',
  name: 'Monitor Run Completed'
})
  .triggerGroup(monitorEvents)
  .input(monitorEvent)
  .output(monitorEvent)
  .eventAttributes(['monitorId', 'collectionUid', 'environmentUid'])
  .matches(payload => monitorEvent.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'monitor.run.completed',
    id: `${input.monitorId}:${input.run.finishedAt}`,
    output: input
  }))
  .build();

const collectionSelection = z.object({
  collectionId: id.describe('Collection ID or UID. Use list_collections to find it.')
});
const collectionEvent = z.object({
  collectionId: id,
  collectionUid: id.optional(),
  name: id,
  updatedAt: timestamp,
  createdAt: timestamp.optional(),
  lastUpdatedBy: id.optional()
});
const collectionResult = z.object({
  info: z.object({
    _postman_id: id,
    uid: id.optional(),
    name: id,
    updatedAt: timestamp,
    createdAt: timestamp.optional(),
    lastUpdatedBy: id.optional()
  })
});
const collectionState = z.object({
  userId,
  collectionId: id,
  updatedAt: timestamp
});

export const collectionEvents = triggerGroup(spec, {
  key: 'collection_updates',
  name: 'Collection Updates',
  eventSchema: collectionEvent,
  selectionSchema: collectionSelection
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { collectionId } = parseWithServiceError(
        collectionSelection,
        ctx.input.selection,
        'Choose a Postman collection to watch.'
      );
      const client = new Client(ctx.auth);
      const user = await getUserId(client);
      const { info } = parseWithServiceError(
        collectionResult,
        await client.getCollection(collectionId),
        'Postman returned invalid collection metadata.'
      );
      if (collectionId !== info._postman_id && collectionId !== info.uid) {
        throw createApiServiceError(
          'Postman returned a different collection than the one selected.'
        );
      }
      const previous =
        ctx.input.state === null
          ? null
          : parseWithServiceError(
              collectionState,
              ctx.input.state,
              'Invalid Postman collection checkpoint.'
            );
      if (
        previous &&
        (previous.collectionId !== info._postman_id || previous.userId !== user)
      ) {
        throw createApiServiceError(
          'The Postman checkpoint belongs to a different collection or user.'
        );
      }
      const updatedState = {
        userId: user,
        collectionId: info._postman_id,
        updatedAt: info.updatedAt
      };
      if (!previous) return { events: [], updatedState };
      if (Date.parse(info.updatedAt) <= Date.parse(previous.updatedAt)) return { events: [] };
      const { _postman_id, uid, ...metadata } = info;
      const payload = { ...metadata, collectionId: _postman_id, collectionUid: uid };
      return {
        events: [{ payload, idempotencyKey: `${payload.collectionId}:${payload.updatedAt}` }],
        updatedState
      };
    }
  })
  .routingMatchers(async ctx => [{ userId: await getUserId(new Client(ctx.auth)) }])
  .build();

export const collectionUpdated = SlateTrigger.create(spec, {
  key: 'collection_updated',
  name: 'Collection Updated'
})
  .triggerGroup(collectionEvents)
  .input(collectionEvent)
  .output(collectionEvent)
  .eventAttributes(['collectionId', 'collectionUid'])
  .matches(payload => collectionEvent.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'collection.updated',
    id: `${input.collectionId}:${input.updatedAt}`,
    output: input
  }))
  .build();
