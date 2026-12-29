import { SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';
import { pollWindow } from './window';

const memberEvents: Record<number, string> = {
  1500: 'member.invited',
  1501: 'member.confirmed',
  1502: 'member.updated',
  1503: 'member.removed',
  1504: 'member.updated_groups',
  1505: 'member.unlinked_sso',
  1506: 'member.enrolled_account_recovery',
  1507: 'member.withdrew_account_recovery',
  1508: 'member.password_reset_by_admin',
  1509: 'member.reset_sso_link',
  1510: 'member.first_sso_login',
  1511: 'member.revoked',
  1512: 'member.restored',
  1515: 'member.deleted',
  1516: 'member.left',
  1517: 'member.automatically_confirmed',
  1518: 'member.self_revoked',
  1519: 'member.two_step_reset_by_admin',
  // 1520, 1521 and 1526 are listed only in the server's EventType enum.
  1520: 'member.revoked_two_step_noncompliance',
  1521: 'member.revoked_single_organization_noncompliance',
  1525: 'member.email_changed_by_admin',
  1526: 'member.confirmed_by_invite_link'
};
const loginEvents: Record<number, string> = {
  1000: 'login.succeeded',
  1005: 'login.failed_password',
  1006: 'login.failed_two_step'
};
const eventSchema = z.object({
  eventKey: z.string(),
  eventType: z.string(),
  eventCode: z.number(),
  occurredAt: z.string(),
  memberId: z.string().optional(),
  actingUserId: z.string().optional(),
  ipAddress: z.string().optional(),
  device: z.number().optional()
});

export const organizationEvents = triggerGroup(spec, {
  key: 'organization_events',
  name: 'Organization Events',
  description: 'Member and login activity from the organization event log.',
  eventSchema
})
  .routingMatchers(async ({ auth }) => [
    { connection: seenEntryKey(auth.organizationId ?? auth.serverUrl) }
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const client = new Client({ ...ctx.auth });
      return pollWindow({
        state: ctx.input.state,
        scope: seenEntryKey(ctx.auth.organizationId ?? ctx.auth.serverUrl),
        overlap: 2 * 60 * 60_000,
        pages: 30,
        read: async ({ from, until, cursor }) => {
          if (from >= until) return { rows: [] };
          const result = await client.listEvents({
            start: new Date(from).toISOString(),
            end: new Date(until).toISOString(),
            continuationToken: cursor
          });
          const rows = result.events.flatMap(event => {
            const name = memberEvents[event.type] ?? loginEvents[event.type];
            const at = Date.parse(event.date);
            if (!name || !Number.isFinite(at)) return [];
            const key = seenEntryKey(
              JSON.stringify([
                event.type,
                event.date,
                event.memberId,
                event.actingUserId,
                event.ipAddress,
                event.device
              ])
            );
            return [
              {
                key,
                at,
                payload: {
                  eventKey: key,
                  eventType: name,
                  eventCode: event.type,
                  occurredAt: event.date,
                  memberId: event.memberId ?? undefined,
                  actingUserId: event.actingUserId ?? undefined,
                  ipAddress: event.ipAddress ?? undefined,
                  device: event.device ?? undefined
                }
              }
            ];
          });
          return { rows, next: result.continuationToken || undefined };
        }
      });
    }
  })
  .build();

export const memberActivity = SlateTrigger.create(spec, {
  key: 'member_event',
  name: 'Member Event',
  description: 'An organization member was invited, confirmed, updated, revoked, or removed.'
})
  .triggerGroup(organizationEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['eventType', 'memberId', 'actingUserId'])
  .matches(value => memberEvents[eventSchema.safeParse(value).data?.eventCode ?? 0] != null)
  .map(async ({ input }) => ({ type: input.eventType, id: input.eventKey, output: input }))
  .build();

export const loginActivity = SlateTrigger.create(spec, {
  key: 'login_event',
  name: 'Login Event',
  description: 'A member logged in or a login attempt failed.'
})
  .triggerGroup(organizationEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['eventType', 'actingUserId'])
  .matches(value => loginEvents[eventSchema.safeParse(value).data?.eventCode ?? 0] != null)
  .map(async ({ input }) => ({ type: input.eventType, id: input.eventKey, output: input }))
  .build();
