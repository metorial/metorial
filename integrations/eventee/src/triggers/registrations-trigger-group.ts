import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const id = z.int().positive();
const localTimestamp = z.string().regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
const providerStatus = z.literal([0, 1, 2]);
const statuses = ['pending', 'confirmed', 'declined'] as const;
const status = z.enum(statuses);
const snapshotLimit = 5_000;
const registration = z.object({
  id,
  status: providerStatus,
  group_id: id.nullish(),
  created_at: localTimestamp,
  updated_at: localTimestamp
});
const savedRegistration = z.object({ id, status: providerStatus, created_at: localTimestamp });
const checkpoint = z.object({
  connection: z.string().regex(/^[a-f0-9]{64}$/),
  registrations: z.array(savedRegistration).max(snapshotLimit)
});
const baseEvent = z.object({
  id: z.string(),
  registrationId: id,
  groupId: id.nullable(),
  status,
  createdAt: localTimestamp,
  updatedAt: localTimestamp
});
const createdEvent = baseEvent.extend({ kind: z.literal('created') });
const statusEvent = baseEvent.extend({
  kind: z.literal('status_changed'),
  previousStatus: status
});
const eventSchema = z.discriminatedUnion('kind', [createdEvent, statusEvent]);
const connectionIdentity = (token: string) => ({
  connection: createHash('sha256').update(token).digest('hex')
});

export const registrations = triggerGroup(spec, {
  key: 'registrations',
  name: 'Registrations',
  description:
    'Watch new registrations and registration status changes for the connected Eventee event.',
  eventSchema
})
  .routingMatchers(async ctx => {
    const token = ctx.auth?.token?.trim();
    return token ? [connectionIdentity(token)] : [];
  })
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const token = ctx.auth?.token?.trim();
      if (!token)
        throw createApiServiceError(
          'Connect an Eventee event API token to watch registrations.'
        );
      const scope = connectionIdentity(token);
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'Invalid saved Eventee registrations checkpoint.'
            );
      const prior =
        saved?.connection === scope.connection
          ? new Map(saved.registrations.map(row => [row.id, row]))
          : null;
      const client = new Client({ token });
      const rows = parseWithServiceError(
        z.array(registration),
        await client.request('GET', '/registrations'),
        'Eventee returned an invalid registrations list.'
      );
      if (rows.length > snapshotLimit)
        throw createApiServiceError(
          `Eventee returned more than ${snapshotLimit} registrations; this event is too large to monitor.`
        );
      const ids = new Set<number>();
      const events: { idempotencyKey: string; payload: z.infer<typeof eventSchema> }[] = [];
      for (const row of rows) {
        if (ids.has(row.id))
          throw createApiServiceError('Eventee returned a duplicate registration ID.');
        ids.add(row.id);
        if (!prior) continue;
        const previous = prior.get(row.id);
        const base = {
          registrationId: row.id,
          groupId: row.group_id ?? null,
          status: statuses[row.status],
          createdAt: row.created_at,
          updatedAt: row.updated_at
        };
        if (!previous || previous.created_at !== row.created_at) {
          const key = `${row.id}:created:${row.created_at}`;
          events.push({ idempotencyKey: key, payload: { ...base, id: key, kind: 'created' } });
        } else if (previous.status !== row.status) {
          const key = `${row.id}:status:${row.updated_at}:${previous.status}:${row.status}`;
          events.push({
            idempotencyKey: key,
            payload: {
              ...base,
              id: key,
              kind: 'status_changed',
              previousStatus: statuses[previous.status]
            }
          });
        }
      }
      return {
        events,
        updatedState: {
          ...scope,
          registrations: rows.map(({ id, status, created_at }) => ({ id, status, created_at }))
        }
      };
    }
  })
  .build();

export const registrationCreated = SlateTrigger.create(spec, {
  key: 'registration_created',
  name: 'Registration Created'
})
  .triggerGroup(registrations)
  .input(createdEvent)
  .output(createdEvent.omit({ kind: true }))
  .eventAttributes(['registrationId', 'groupId', 'status'])
  .matches(payload => createdEvent.safeParse(payload).success)
  .map(async ctx => {
    const { kind: _, ...output } = ctx.input;
    return { type: 'registration.created', id: output.id, output };
  })
  .build();

export const registrationStatusChanged = SlateTrigger.create(spec, {
  key: 'registration_status_changed',
  name: 'Registration Status Changed'
})
  .triggerGroup(registrations)
  .input(statusEvent)
  .output(statusEvent.omit({ kind: true }))
  .eventAttributes(['registrationId', 'groupId', 'previousStatus', 'status'])
  .matches(payload => statusEvent.safeParse(payload).success)
  .map(async ctx => {
    const { kind: _, ...output } = ctx.input;
    return { type: 'registration.status_changed', id: output.id, output };
  })
  .build();
