import { createApiServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { eventsRegion } from '../auth';
import { EventsClient } from '../lib/events-client';
import { spec } from '../spec';

const uuid = z.string().regex(/^[A-Za-z0-9]{26}$/);
const cursor = z.string().min(1).max(8192);
const timestamp = z.string().datetime({ offset: true });
const userAction = z.enum(['activate', 'reactive', 'suspend', 'delete']);
const membershipAction = z.enum(['join', 'leave', 'role']);
const auditAction = z.enum([...userAction.options, ...membershipAction.options]);
const envelope = z.object({
  action: z.string(),
  object_type: z.string(),
  account_uuid: uuid.or(z.literal('')).nullish()
});
const record = envelope.extend({
  uuid,
  timestamp,
  object_uuid: uuid,
  aux_uuid: uuid.or(z.literal('')).nullish()
});
const pageSchema = z.object({
  cursor,
  has_more: z.boolean(),
  items: z.array(z.unknown()).max(1000)
});
const stateSchema = z.object({ region: eventsRegion, accountId: uuid, cursor });
const output = z.object({
  eventId: uuid,
  accountId: uuid,
  occurredAt: timestamp,
  objectType: z.enum(['user', 'gm']),
  action: auditAction,
  userId: uuid.optional(),
  groupId: uuid.optional()
});
const eventSchema = output.extend({ region: eventsRegion });
const tokenInfo = z.object({ account_uuid: uuid, features: z.array(z.string()) });
const accountIdentity = async (client: EventsClient) => {
  const parsed = tokenInfo.safeParse(await client.inspectAuditToken());
  if (!parsed.success || !parsed.data.features.includes('auditevents'))
    throw createApiServiceError(
      '1Password Events API token must have access to audit events.'
    );
  return parsed.data.account_uuid;
};
const eventKey = (region: string, accountId: string, eventId: string) =>
  `${region}:${accountId}:${eventId}`;

// https://developer.1password.com/docs/events-api/reference/#post-apiv2auditevents
// https://developer.1password.com/docs/events-api/audit-events/
export const auditLifecycle = triggerGroup(spec, {
  key: 'audit_lifecycle',
  name: 'Account Administrative Lifecycle',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      if (ctx.auth.authType !== 'events_api') return { events: [] };
      const region = ctx.auth.eventsRegion ?? 'us';
      const client = new EventsClient({ token: ctx.auth.token, region });
      const accountId = await accountIdentity(client);
      const saved = stateSchema.safeParse(ctx.input.state);
      if (
        ctx.input.state != null &&
        (!saved.success || saved.data.accountId !== accountId || saved.data.region !== region)
      ) {
        throw createApiServiceError('1Password audit checkpoint does not match this account.');
      }

      const startTime = new Date().toISOString();
      const events = new Map<
        string,
        { payload: z.infer<typeof eventSchema>; idempotencyKey: string }
      >();
      const cursors = new Set<string>();
      let next = saved.success ? saved.data.cursor : undefined;
      for (let page = 0; page < 4; page++) {
        const result = pageSchema.safeParse(
          await client.pollAuditEvents(next ? { cursor: next } : { startTime, limit: 100 })
        );
        if (!result.success)
          throw createApiServiceError('1Password returned an invalid audit page.');
        const { items, cursor: latest, has_more } = result.data;
        if (next) cursors.add(next);
        if ((items.length > 0 || has_more) && cursors.has(latest))
          throw createApiServiceError('1Password audit pagination did not advance.');
        for (const raw of items) {
          const header = envelope.safeParse(raw);
          if (!header.success)
            throw createApiServiceError('1Password returned an invalid audit event.');
          if (header.data.account_uuid && header.data.account_uuid !== accountId) continue;
          const { action, object_type } = header.data;
          const user = object_type === 'user' && userAction.safeParse(action).success;
          const membership =
            object_type === 'gm' && membershipAction.safeParse(action).success;
          if (!user && !membership) continue;
          const parsed = record.safeParse(raw);
          if (!parsed.success)
            throw createApiServiceError('1Password returned an invalid lifecycle event.');
          const { uuid: eventId, timestamp: occurredAt, object_uuid, aux_uuid } = parsed.data;
          const key = eventKey(region, accountId, eventId);
          events.set(key, {
            idempotencyKey: key,
            payload: {
              region,
              eventId,
              accountId,
              occurredAt,
              action: auditAction.parse(action),
              objectType: user ? 'user' : 'gm',
              userId: (user ? object_uuid : aux_uuid) || undefined,
              groupId: membership ? object_uuid : undefined
            }
          });
        }
        next = latest;
        if (!has_more) break;
      }
      return {
        events: [...events.values()],
        updatedState: { region, accountId, cursor: next! }
      };
    }
  })
  .routingMatchers(async ctx => {
    if (ctx.auth.authType !== 'events_api') return [];
    const region = ctx.auth.eventsRegion ?? 'us';
    const client = new EventsClient({ token: ctx.auth.token, region });
    return [{ region, accountId: await accountIdentity(client) }];
  })
  .build();

export const lifecycleTriggers = [
  {
    objectType: 'user',
    prefix: 'user',
    key: 'user_lifecycle_changed',
    name: 'User Lifecycle Changed'
  },
  {
    objectType: 'gm',
    prefix: 'group.membership',
    key: 'group_membership_changed',
    name: 'Group Membership Changed'
  }
].map(({ objectType, prefix, key, name }) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(auditLifecycle)
    .input(eventSchema)
    .output(output)
    .eventAttributes(['action', 'accountId', 'userId', 'groupId'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return (
        parsed.success &&
        parsed.data.objectType === objectType &&
        (objectType === 'user' ? userAction : membershipAction).safeParse(parsed.data.action)
          .success
      );
    })
    .map(async ({ input: { region, ...data } }) => ({
      type: `${prefix}.${data.action === 'reactive' ? 'reactivate' : data.action}`,
      id: eventKey(region, data.accountId, data.eventId),
      output: data
    }))
    .build()
);
