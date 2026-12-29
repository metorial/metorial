import { randomBytes } from 'node:crypto';
import { ServiceError } from '@lowerdeck/error';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { GrafanaClient, type GrafanaClientConfig } from '../lib/client';
import { spec } from '../spec';

const signatureHeader = 'X-Grafana-Alerting-Signature';
const timestampHeader = 'X-Grafana-Alerting-Timestamp';
const orgId = z.number().int().positive();
const uidSchema = z.string().regex(/^[a-f0-9]{32}$/);
const target = z.object({ instance: z.string().min(1), orgId });
const registration = target.extend({
  uid: uidSchema,
  url: z.string().url(),
  secret: z.string().regex(/^[a-f0-9]{64}$/)
});
const status = z.enum(['firing', 'resolved']);
const alert = z.object({
  fingerprint: z.string().regex(/^[a-f0-9]{1,32}$/),
  status,
  startsAt: z.iso.datetime({ offset: true }),
  endsAt: z.iso.datetime({ offset: true }),
  labels: z.record(z.string(), z.string()),
  annotations: z.record(z.string(), z.string()),
  generatorURL: z.string(),
  dashboardURL: z.string().optional(),
  panelURL: z.string().optional()
});
const output = alert.extend({ orgId, contactPoint: z.string().min(1) });
const event = output.extend({ instance: target.shape.instance });
const envelope = z.object({
  orgId,
  receiver: z.string(),
  version: z.literal('1'),
  truncatedAlerts: z.number().int().nonnegative(),
  alerts: z.array(alert)
});
const created = z.object({
  uid: uidSchema,
  name: z.string(),
  type: z.literal('webhook'),
  disableResolveMessage: z.literal(false).optional(),
  settings: z.object({
    url: z.string(),
    httpMethod: z.literal('POST').optional(),
    hmacConfig: z.object({
      header: z.literal(signatureHeader),
      timestampHeader: z.literal(timestampHeader),
      secret: z.string().optional()
    })
  })
});
const contactName = (uid: string) => `Alert Events ${uid}`;
const targetId = (value: z.infer<typeof target>) =>
  JSON.stringify([value.instance, value.orgId]);
const eventId = (value: z.infer<typeof event>) =>
  JSON.stringify([
    value.instance,
    value.orgId,
    value.fingerprint,
    value.startsAt,
    value.status,
    value.status === 'resolved' ? value.endsAt : null
  ]);

const getScope = async (config: Omit<GrafanaClientConfig, 'token'>, token: string) => {
  const instance = config.instanceUrl.replace(/\/+$/, '');
  const client = new GrafanaClient({ ...config, instanceUrl: instance, token });
  const organization = parseWithServiceError(
    z.object({ id: orgId, name: z.string() }),
    await client.getCurrentOrganization(),
    'Invalid Grafana organization response.'
  );
  if (config.organizationId && String(organization.id) !== config.organizationId.trim()) {
    throw createApiServiceError(
      'The Grafana connection did not resolve to the configured organization.'
    );
  }
  return { client, identity: { instance, orgId: organization.id }, name: organization.name };
};

export const alertEvents = triggerGroup(spec, {
  key: 'alert_events',
  name: 'Alert Notifications',
  eventSchema: event
})
  // Automatic delivery is routed through the organization target subscription.
  .routingMatchers(async () => [])
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw createApiServiceError('Invalid Grafana target page token.');
        const { client, identity, name } = await getScope(ctx.config, ctx.auth.token);
        try {
          // A scoped read also confirms access to the Alerting provisioning service.
          await client.listContactPoints('Alert Events eligibility check');
        } catch (error) {
          if (
            error instanceof ServiceError &&
            [403, 404].includes(Number(error.data.upstreamStatus))
          ) {
            return { targets: [], nextPageToken: null, isPartial: true };
          }
          throw error;
        }
        return {
          targets: [
            {
              webhookTargetIdentifier: targetId(identity),
              webhookTargetPayload: identity,
              name,
              metadata: { orgId: identity.orgId },
              targetOwnership: 'multi_user' as const
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const savedTarget = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Grafana organization target.'
        );
        const { client, identity } = await getScope(ctx.config, ctx.auth.token);
        if (
          targetId(identity) !== ctx.input.webhookTargetIdentifier ||
          targetId(savedTarget) !== targetId(identity)
        ) {
          throw createApiServiceError(
            'The Grafana alert target no longer matches the connection.'
          );
        }
        let url: URL;
        try {
          url = new URL(ctx.input.webhookUrl);
        } catch {
          throw createApiServiceError('Invalid Grafana webhook URL.');
        }
        if (url.protocol !== 'https:' || url.username || url.password || url.hash) {
          throw createApiServiceError(
            'Enter an HTTPS Grafana webhook URL without credentials or fragments.'
          );
        }
        const uid = randomBytes(16).toString('hex');
        const secret = randomBytes(32).toString('hex');
        const name = contactName(uid);
        let result: unknown;
        try {
          result = await client.createContactPoint({
            uid,
            name,
            type: 'webhook',
            disableResolveMessage: false,
            settings: {
              url: url.href,
              httpMethod: 'POST',
              hmacConfig: { secret, header: signatureHeader, timestampHeader }
            }
          });
        } catch (error) {
          const status = error instanceof ServiceError ? error.data.upstreamStatus : undefined;
          if (typeof status !== 'number' || status >= 500) {
            try {
              await client.deleteContactPoint(uid);
            } catch {
              ctx.warn('grafana_webhook_create_cleanup_failed');
            }
          }
          throw error;
        }
        const point = created.safeParse(result);
        if (
          !point.success ||
          point.data.uid !== uid ||
          point.data.name !== name ||
          point.data.settings.url !== url.href ||
          // Grafana before 12.0 keeps this secret in plain text; before 11.6 it never signs.
          point.data.settings.hmacConfig.secret === secret
        ) {
          await client.deleteContactPoint(uid);
          throw createApiServiceError(
            'Grafana returned an unexpected alert contact point configuration. Grafana 12.0 or later is required.'
          );
        }
        return {
          webhookRegistrationIdentifier: uid,
          webhookRegistrationPayload: { ...identity, uid, secret, url: url.href }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid Grafana contact point registration.'
        );
        const { client, identity } = await getScope(ctx.config, ctx.auth.token);
        if (targetId(identity) !== targetId(saved))
          throw createApiServiceError(
            'The Grafana contact point belongs to a different organization.'
          );
        // Grafana returns 204 even when this integration UID is already absent.
        // A 404 is not a confirmation: list responses can omit inaccessible resources.
        await client.deleteContactPoint(saved.uid);
      }
    },
    async process(ctx) {
      const { request } = ctx.input;
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn(`grafana_webhook_${reason}`);
        return skipWebhook(`grafana_webhook_${reason}`, { status, headers, body: '' });
      };
      const config = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!config.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST') return reject('method_invalid', 405, { Allow: 'POST' });
      const timestamp = request.headers.get(timestampHeader);
      const signature = request.headers.get(signatureHeader);
      if (
        !timestamp ||
        !/^\d{10}$/.test(timestamp) ||
        !signature ||
        !/^[a-f0-9]{64}$/.test(signature)
      ) {
        return reject('signature_invalid', 401);
      }
      if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300)
        return reject('timestamp_stale', 401);
      const raw = Buffer.from(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: config.data.secret,
          signature,
          digest: 'hex',
          payload: Buffer.concat([Buffer.from(`${timestamp}:`), raw])
        })
      )
        return reject('signature_invalid', 401);
      let json: unknown;
      try {
        json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return reject('json_invalid', 400);
      }
      const body = envelope.safeParse(json);
      if (!body.success) return reject('payload_invalid', 400);
      if (body.data.orgId !== config.data.orgId) return reject('identity_mismatch', 403);
      if (body.data.truncatedAlerts) ctx.warn('grafana_webhook_alerts_truncated');
      const events = new Map<
        string,
        { payload: z.infer<typeof event>; matchers: []; idempotencyKey: string }
      >();
      for (const alert of body.data.alerts) {
        const payload = {
          ...alert,
          orgId: body.data.orgId,
          instance: config.data.instance,
          contactPoint: body.data.receiver
        };
        const idempotencyKey = eventId(payload);
        events.set(idempotencyKey, { payload, matchers: [], idempotencyKey });
      }
      return { events: [...events.values()], response: { status: 200, body: '' } };
    }
  })
  .build();

const alertTrigger = (status: 'firing' | 'resolved', key: string, name: string) =>
  SlateTrigger.create(spec, {
    key,
    name,
    description: `Fires when Grafana sends a ${status} alert notification.`
  })
    .triggerGroup(alertEvents)
    .input(event)
    .output(output)
    .eventAttributes(['orgId', 'fingerprint', 'status'])
    .matches(payload => {
      const parsed = event.safeParse(payload);
      return parsed.success && parsed.data.status === status;
    })
    .map(async ({ input }) => ({
      type: `alert.${status}`,
      id: eventId(input),
      output: output.parse(input)
    }))
    .build();

export const alertFiring = alertTrigger('firing', 'alert_firing', 'Alert Firing');
export const alertResolved = alertTrigger('resolved', 'alert_resolved', 'Alert Resolved');
