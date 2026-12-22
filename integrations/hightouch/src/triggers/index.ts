import { randomBytes, randomUUID } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const workspaceId = z.number().int().positive();
const workspaceSlug = z
  .string()
  .regex(/^[A-Za-z0-9_-]+$/)
  .max(128);
const settings = z.object({
  workspaceId: workspaceId.describe('Workspace ID from a sync returned by List Syncs.'),
  workspaceSlug: workspaceSlug.describe('Workspace slug, the first path segment in Hightouch.')
});
const registration = settings.extend({ secret: z.string().regex(/^[a-f0-9]{64}$/) });
const status = z.enum(['warning', 'critical', 'healthy']);
const output = z.object({
  syncId: z.number().int().positive(),
  syncName: z.string(),
  syncUrl: z.url(),
  description: z.string().nullable(),
  syncLabels: z.record(z.string(), z.string()),
  destinationLabels: z.record(z.string(), z.string()),
  newStatus: status,
  oldStatus: z.enum(['warning', 'critical', 'healthy', 'disabled']).optional(),
  trigger: z.object({
    displayName: z.string(),
    status,
    displayMessage: z.string(),
    error: z.string().optional()
  })
});
const eventSchema = output.extend({ workspaceId, deliveryId: z.uuid() });
const envelope = z.object({ resourceType: z.string() });
// https://docs.hightouch.com/syncs/alerting#webhook-payload
const syncAlert = envelope.extend({
  resourceType: z.literal('Sync'),
  resourceId: z.string().regex(/^[1-9]\d*$/),
  resourceName: output.shape.syncName,
  resourceUrl: output.shape.syncUrl,
  resourceDescription: output.shape.description,
  resourceLabels: output.shape.syncLabels,
  destinationLabels: output.shape.destinationLabels,
  newStatus: status,
  oldStatus: output.shape.oldStatus,
  trigger: output.shape.trigger
});
const routingMatcher = (workspaceId: number) => ({ workspaceId });
const header = 'x-hightouch-alert-token';

export const syncAlerts = triggerGroup(spec, {
  key: 'sync_alerts',
  name: 'Sync Alerts',
  description: 'Receive notifications when Hightouch sync alerts fire or recover.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: settings,
      fullConfigSchema: registration,
      setup: async ({ input }) => {
        const secret = randomBytes(32).toString('hex');
        return {
          webhookSetupDocument: [
            'Enable advanced alerting in Hightouch. Use List Syncs with the workspace API key to find the Workspace ID, and copy the workspace slug from the Hightouch URL.',
            'Enter both values and complete setup before saving or testing the webhook in Hightouch.',
            'In the same workspace, go to Integrations > Alerting > Recipients and add a Webhook recipient. Choose its severity and destinations, or add it per sync.',
            `Use the receive URL from the completed setup: \`${input.webhookUrl}\`.`,
            `Add the custom header \`${header}\` with value \`${secret}\`. Remove the recipient in Hightouch when you stop using it.`
          ].join('\n\n'),
          partialWebhookRegistrationPayload: { secret }
        };
      },
      finish: async ({ input }) => ({
        webhookRegistrationPayload: parseWithServiceError(
          registration,
          {
            ...input.userWebhookRegistrationPayload,
            secret: input.partialWebhookRegistrationPayload.secret
          },
          'Enter the Hightouch workspace ID and slug, or restart webhook setup.'
        )
      })
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `hightouch_webhook_${reason}`;
        ctx.warn({ message: code });
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST') return reject('method_invalid', 405, { Allow: 'POST' });
      if (!timingSafeStringEqual(saved.data.secret, request.headers.get(header)))
        return reject('secret_invalid', 401);
      let raw: unknown;
      try {
        raw = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return reject('body_invalid', 400);
      }
      const type = envelope.safeParse(raw);
      if (!type.success) return reject('payload_invalid', 400);
      if (type.data.resourceType !== 'Sync') return reject('resource_unsupported', 200);
      const result = syncAlert.safeParse(raw);
      if (!result.success) return reject('payload_invalid', 400);
      const alert = result.data;
      const syncId = Number(alert.resourceId);
      if (!output.shape.syncId.safeParse(syncId).success)
        return reject('payload_invalid', 400);
      const url = new URL(alert.resourceUrl);
      if (url.origin !== 'https://app.hightouch.com' || url.username || url.password)
        return reject('origin_mismatch', 403);
      // The slug can change. Routing and mapping use the stable workspace ID,
      // and the receiving API key must still be able to read this exact sync.
      if (url.pathname.split('/')[1] !== saved.data.workspaceSlug)
        ctx.warn({ message: 'hightouch_webhook_workspace_slug_changed' });
      const payload = {
        workspaceId: saved.data.workspaceId,
        // No provider ID or timestamp: two real transitions can have identical bodies.
        deliveryId: randomUUID(),
        syncId,
        syncName: alert.resourceName,
        syncUrl: alert.resourceUrl,
        description: alert.resourceDescription,
        syncLabels: alert.resourceLabels,
        destinationLabels: alert.destinationLabels,
        newStatus: alert.newStatus,
        oldStatus: alert.oldStatus,
        trigger: alert.trigger
      };
      return {
        events: [{ payload, matchers: [routingMatcher(payload.workspaceId)] }],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ({ auth }) => {
    const { data } = await new Client({ token: auth.token }).listSyncs({ limit: 1 });
    const first = data[0];
    return first ? [routingMatcher(first.workspaceId)] : [];
  })
  .build();

const alertTrigger = (recovery: boolean) => {
  const key = recovery ? 'sync_alert_recovered' : 'sync_alert_fired';
  const input = eventSchema.extend({
    newStatus: recovery ? z.literal('healthy') : z.enum(['warning', 'critical'])
  });
  return SlateTrigger.create(spec, {
    key,
    name: recovery ? 'Sync Alert Recovered' : 'Sync Alert Fired',
    description: recovery
      ? 'A Hightouch sync alert returned to healthy.'
      : 'A Hightouch sync alert changed to warning or critical.'
  })
    .triggerGroup(syncAlerts)
    .input(input)
    .output(output)
    .eventAttributes(['syncId', 'newStatus'])
    .matches(payload => input.safeParse(payload).success)
    .map(async ({ auth, input }) => {
      const { workspaceId, deliveryId, ...output } = input;
      const sync = await new Client({ token: auth.token }).getSync(output.syncId);
      if (sync.workspaceId !== workspaceId || sync.syncId !== output.syncId)
        throw createApiServiceError(
          'The Hightouch sync does not belong to the connected workspace.'
        );
      return {
        type: recovery ? 'sync_alert.recovered' : 'sync_alert.fired',
        id: deliveryId,
        output
      };
    })
    .build();
};

export const syncAlertFired = alertTrigger(false);
export const syncAlertRecovered = alertTrigger(true);
