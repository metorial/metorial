import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { LastPassClient } from '../lib/client';
import type { LastPassEvent } from '../lib/types';
import { spec } from '../spec';

const hour = 60 * 60_000;
// Report times use the account's own time zone, so the window covers every offset.
const margin = 36 * hour;
const eventSchema = z.object({
  eventKey: z.string(),
  category: z.enum(['failed_login', 'admin_action']),
  action: z.string(),
  time: z.string(),
  username: z.string(),
  ipAddress: z.string(),
  data: z.string()
});
const stateSchema = z.object({
  scope: z.string(),
  through: z.number(),
  seen: z.array(z.string())
});
const format = (at: number) => new Date(at).toISOString().slice(0, 19).replace('T', ' ');
const failedLogin = /fail.*log ?in|log ?in.*fail/i;

export const reportEvents = triggerGroup(spec, {
  key: 'report_events',
  name: 'Report Events',
  description: 'Failed logins and admin actions from the event report.',
  eventSchema
})
  .routingMatchers(async ({ auth }) => [{ companyId: auth.companyId }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const scope = seenEntryKey(ctx.auth.companyId);
      const prior = ctx.input.state
        ? parseWithServiceError(
            stateSchema,
            ctx.input.state,
            'The saved LastPass report checkpoint is invalid.'
          )
        : null;
      const state = prior?.scope === scope ? prior : null;
      const now = Date.now();
      const from = format(Math.min(state?.through ?? now, now) - margin);
      const to = format(now + margin);
      const client = new LastPassClient(ctx.auth);
      const previous = new Set(state?.seen);
      const current: string[] = [];
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];

      for (const admin of [false, true]) {
        const occurrences = new Map<string, number>();
        let next: string | undefined;
        for (let page = 0; ; page++) {
          if (page === 10) {
            ctx.warn('lastpass_report_page_limit');
            break;
          }
          const report = await client.getEventReport({ from, to, admin, next });
          for (const row of Object.values<LastPassEvent>(report.data)) {
            const category = admin
              ? ('admin_action' as const)
              : failedLogin.test(row.Action)
                ? ('failed_login' as const)
                : null;
            if (!category) continue;
            const identity = JSON.stringify([
              category,
              row.Time,
              row.Username,
              row.IP_Address,
              row.Action,
              row.Data
            ]);
            const count = occurrences.get(identity) ?? 0;
            occurrences.set(identity, count + 1);
            const key = seenEntryKey(`${identity}:${count}`);
            current.push(key);
            if (!state || previous.has(key)) continue;
            events.push({
              idempotencyKey: key,
              payload: {
                eventKey: key,
                category,
                action: row.Action,
                time: row.Time,
                username: row.Username,
                ipAddress: row.IP_Address,
                data: row.Data
              }
            });
          }
          if (!report.next) break;
          if (report.next === next)
            throw createApiServiceError('LastPass repeated a report cursor.');
          next = report.next;
        }
      }
      return { events, updatedState: { scope, through: now, seen: current.slice(0, 20_000) } };
    }
  })
  .build();

function reportTrigger(
  category: 'failed_login' | 'admin_action',
  name: string,
  description: string
) {
  return SlateTrigger.create(spec, { key: category, name, description })
    .triggerGroup(reportEvents)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['username', 'action'])
    .matches(value => eventSchema.safeParse(value).data?.category === category)
    .map(async ({ input }) => ({
      type: `lastpass.${category}`,
      id: input.eventKey,
      output: input
    }))
    .build();
}

export const failedLoginRecorded = reportTrigger(
  'failed_login',
  'Failed Login',
  'A login attempt to a LastPass account failed.'
);
export const adminActionRecorded = reportTrigger(
  'admin_action',
  'Admin Action',
  'An administrator action was recorded.'
);
