import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from '@slates/provider';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

let timestamp = z.iso.datetime({ offset: true });
let alertSchema = z.object({
  id: z.guid(),
  rule_id: z.guid(),
  resource_urn: z.string().optional(),
  severity: z.enum(['warning', 'critical']),
  status: z.enum(['active', 'resolved']),
  triggered_at: timestamp,
  value: z.number()
});
let eventSchema = z.object({ account: z.string(), alert: alertSchema });
let pageSchema = z.object({
  alert_instances: z.array(alertSchema).max(200).default([]),
  links: z.object({ pages: z.object({ next: z.string().optional() }).optional() }).optional(),
  meta: z.object({ total: z.number().int().nonnegative() })
});
let accountSchema = z.object({
  uuid: z.string().min(1),
  team: z.object({ uuid: z.string().min(1).optional() }).optional()
});
let pageBudget = 10;
let seenLimit = (pageBudget + 1) * 200;
let overlapMs = 60 * 60 * 1000;
let maxCatchupMs = 24 * overlapMs;
let stateSchema = z.object({
  account: z.string(),
  through: z.number().int().nonnegative(),
  seen: z.array(z.object({ id: z.guid(), at: z.number().int().nonnegative() })).max(seenLimit)
});

let getAccountIdentity = async (client: Client, token: string) => {
  let profile = parseWithServiceError(
    accountSchema,
    await client.getAccount(),
    'DigitalOcean did not identify this connection.'
  );
  if (!profile.team || profile.team.uuid) {
    let account = profile.team ? `team:${profile.team.uuid}` : `user:${profile.uuid}`;
    return { account, checkpointScope: account };
  }
  // User IDs and optional team names cannot distinguish two team-scoped connections.
  // Use a fingerprint of the team-bound credential only for routing and saved state.
  let fingerprint = createHash('sha256')
    .update('digital-ocean:insights:team-checkpoint\0')
    .update(token)
    .digest('hex');
  return {
    account: `unnamed-team-user:${profile.uuid}`,
    checkpointScope: `team-credential:${fingerprint}`
  };
};
let eventId = (account: string, instanceId: string) => `${account}:${instanceId}`;

export let insightAlertEvents = triggerGroup(spec, {
  key: 'insights_alert_events',
  name: 'Insights Alert Events',
  description: 'Checks the connected team for new Insights alert instances every 15 minutes.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let client = new Client(ctx.auth);
      let { account } = await getAccountIdentity(client, ctx.auth.token);
      let now = Date.now();
      let previous =
        ctx.input.state === null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved DigitalOcean alert checkpoint is invalid.'
            );
      if (previous?.account !== account) previous = null;
      if (previous && previous.through > now) {
        throw createApiServiceError(
          'The saved DigitalOcean alert checkpoint is ahead of the current time.'
        );
      }
      let from = (previous?.through ?? now) - overlapMs;
      if (from < now - maxCatchupMs) {
        ctx.warn({
          reason: 'digital_ocean_alert_poll_outage_limit',
          message: 'Alert polling can resume only for the last 24 hours.'
        });
        from = now - maxCatchupMs;
      }
      let seen = new Map(
        previous?.seen
          .filter(item => item.at >= now - overlapMs)
          .map(item => [item.id, item.at])
      );
      let alreadySeen = new Set(previous?.seen.map(item => item.id));
      let events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];

      for (let page = 1; page <= pageBudget; page++) {
        let response = parseWithServiceError(
          pageSchema,
          await client.listAlertInstances(page),
          'DigitalOcean returned an invalid alert instance page.'
        );
        let passedWindow = false;
        for (let alert of response.alert_instances) {
          let at = Date.parse(alert.triggered_at);
          if (at < from) {
            passedWindow = true;
            continue;
          }
          if (at > now || alreadySeen.has(alert.id)) continue;
          alreadySeen.add(alert.id);
          if (at >= now - overlapMs) seen.set(alert.id, at);
          if (previous)
            events.push({
              payload: { account, alert },
              idempotencyKey: eventId(account, alert.id)
            });
        }
        let hasNext = !!response.links?.pages?.next || response.meta.total > page * 200;
        if (passedWindow || !hasNext) {
          let entries = [...seen].sort((a, b) => b[1] - a[1]);
          if (entries.length > seenLimit) {
            throw createApiServiceError(
              'Too many recent DigitalOcean alerts to save the complete checkpoint.'
            );
          }
          return {
            events,
            updatedState: {
              account,
              through: now,
              seen: entries.map(([id, at]) => ({ id, at }))
            }
          };
        }
      }
      throw createApiServiceError(
        'DigitalOcean returned too many alert pages to complete this poll.',
        {
          reason: 'digital_ocean_alert_poll_page_limit'
        }
      );
    }
  })
  .routingMatchers(async ctx => {
    let { checkpointScope } = await getAccountIdentity(new Client(ctx.auth), ctx.auth.token);
    return [{ account: checkpointScope }];
  })
  .build();

export let insightAlertTriggered = SlateTrigger.create(spec, {
  key: 'insights_alert_triggered',
  name: 'Insights Alert Triggered',
  description: 'An Insights rule breached a threshold and created an alert instance.'
})
  .triggerGroup(insightAlertEvents)
  .input(eventSchema)
  .output(
    z.object({
      alertId: z.string(),
      ruleId: z.string(),
      resourceUrn: z.string().nullable(),
      severity: alertSchema.shape.severity,
      status: alertSchema.shape.status,
      triggeredAt: timestamp,
      value: z.number()
    })
  )
  .eventAttributes(['alertId', 'ruleId', 'resourceUrn', 'severity'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { account, alert } }) => ({
    type: 'insights.alert.triggered',
    id: eventId(account, alert.id),
    output: {
      alertId: alert.id,
      ruleId: alert.rule_id,
      resourceUrn: alert.resource_urn || null,
      severity: alert.severity,
      status: alert.status,
      triggeredAt: alert.triggered_at,
      value: alert.value
    }
  }))
  .build();
