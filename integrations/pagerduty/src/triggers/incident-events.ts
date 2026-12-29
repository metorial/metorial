import { ServiceError } from '@lowerdeck/error';
import { SlateTrigger, skipWebhook, triggerGroup, verifyHmacSignature } from 'slates';
import { z } from 'zod';
import { PagerDutyClient } from '../lib/client';
import { pagerDutyServiceError } from '../lib/errors';
import { spec } from '../spec';
import {
  incidentEventSchema,
  incidentEventTypes,
  resourceIdSchema,
  webhookEnvelopeSchema
} from './incident-event-schemas';

const pageSize = 100;
const pageBudget = 10;
const day = 86_400_000;
const pageTokenSchema = z.string().regex(/^[1-9]\d*$/);
const accountHostSchema = z.string().regex(/^[a-z0-9][a-z0-9-]*(?:\.eu)?\.pagerduty\.com$/);
const webhookUrlSchema = z.url({ protocol: /^https$/ }).refine(value => {
  if (!URL.canParse(value)) return false;
  const { username, password, hash } = new URL(value);
  return !username && !password && !hash;
});
const targetSchema = z.object({
  region: z.enum(['us', 'eu']),
  serviceId: resourceIdSchema,
  accountHost: accountHostSchema
});
const savedSchema = targetSchema.extend({
  subscriptionId: resourceIdSchema,
  webhookUrl: webhookUrlSchema,
  secret: z.string().min(1)
});
const subscriptionFilter = z.object({
  type: z.literal('service_reference'),
  id: resourceIdSchema
});
const subscriptionSchema = z.object({
  type: z.literal('webhook_subscription'),
  id: resourceIdSchema,
  active: z.literal(true),
  events: z.array(z.string()),
  filter: subscriptionFilter,
  delivery_method: z.object({
    type: z.literal('http_delivery_method'),
    url: z.string(),
    secret: z.string().min(1),
    temporarily_disabled: z.boolean().optional()
  })
});
const listSchema = z.object({
  more: z.boolean(),
  webhook_subscriptions: z.array(
    z.object({
      id: resourceIdSchema,
      filter: subscriptionFilter,
      delivery_method: z.object({ url: z.string() })
    })
  )
});
const serviceSchema = z.object({
  id: resourceIdSchema,
  html_url: z.url({ protocol: /^https$/ }),
  name: z.string().optional(),
  summary: z.string().optional()
});

const targetIdentifier = (target: z.infer<typeof targetSchema>) =>
  `${target.region}:${target.serviceId}`;

function serviceTarget(value: unknown, region: 'us' | 'eu') {
  const service = serviceSchema.safeParse(value);
  if (!service.success) return null;
  const accountHost = accountHostSchema.safeParse(new URL(service.data.html_url).hostname);
  if (
    !accountHost.success ||
    accountHost.data.endsWith('.eu.pagerduty.com') !== (region === 'eu')
  ) {
    return null;
  }
  return {
    name: service.data.name || service.data.summary || service.data.id,
    target: { region, serviceId: service.data.id, accountHost: accountHost.data }
  };
}

async function verifyTarget(
  client: PagerDutyClient,
  region: 'us' | 'eu',
  target: z.infer<typeof targetSchema>
) {
  if (target.region !== region) {
    throw pagerDutyServiceError('The PagerDuty connection is in a different region.');
  }
  const current = serviceTarget(await client.getService(target.serviceId), region);
  if (!current || current.target.serviceId !== target.serviceId) {
    throw pagerDutyServiceError('The PagerDuty connection does not match the saved service.');
  }
  return current.target.accountHost;
}

async function hasSubscription(client: PagerDutyClient, saved: z.infer<typeof savedSchema>) {
  // PagerDuty allows at most 10 subscriptions on a service. Reject incomplete or unscoped lists.
  const list = listSchema.safeParse(
    await client.listWebhookSubscriptions({ limit: pageSize, serviceId: saved.serviceId })
  );
  if (
    !list.success ||
    list.data.more ||
    list.data.webhook_subscriptions.some(hook => hook.filter.id !== saved.serviceId)
  ) {
    throw pagerDutyServiceError('Cannot confirm the PagerDuty service subscription list.');
  }
  const hook = list.data.webhook_subscriptions.find(hook => hook.id === saved.subscriptionId);
  if (hook && hook.delivery_method.url !== saved.webhookUrl) {
    throw pagerDutyServiceError('The PagerDuty subscription URL no longer matches.');
  }
  return !!hook;
}

const status = (error: unknown) =>
  error instanceof ServiceError ? error.data.upstreamStatus : undefined;

export let incidentEvents = triggerGroup(spec, {
  key: 'incident_events',
  name: 'Incident Events',
  description: 'Receive incident lifecycle events from PagerDuty services.',
  eventSchema: incidentEventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        const token = pageTokenSchema.nullable().safeParse(ctx.input.pageToken);
        const page = token.success ? Number(token.data) : pageBudget;
        if (page >= pageBudget) {
          throw pagerDutyServiceError('Invalid PagerDuty service page token.');
        }
        const region = ctx.config.region;
        const client = new PagerDutyClient({ ...ctx.auth, region });
        const data = await client.listServices({ limit: pageSize, offset: page * pageSize });
        const parsed = z
          .object({ services: z.array(z.unknown()), more: z.boolean() })
          .safeParse(data);
        if (!parsed.success) throw pagerDutyServiceError('Invalid PagerDuty service list.');
        let isPartial = parsed.data.more && page + 1 === pageBudget;
        const targets = new Map<
          string,
          {
            webhookTargetIdentifier: string;
            webhookTargetPayload: z.infer<typeof targetSchema>;
            targetOwnership: 'multi_user';
            name: string;
            metadata: { serviceId: string };
          }
        >();
        for (const service of parsed.data.services) {
          const entry = serviceTarget(service, region);
          if (!entry) {
            isPartial = true;
            continue;
          }
          const identifier = targetIdentifier(entry.target);
          // The service API does not expose webhook-management permission. Registration
          // is the authoritative write check for each discovered service.
          targets.set(identifier, {
            webhookTargetIdentifier: identifier,
            webhookTargetPayload: entry.target,
            name: entry.name,
            metadata: { serviceId: entry.target.serviceId },
            targetOwnership: 'multi_user'
          });
        }
        if (isPartial) ctx.warn('pagerduty_service_discovery_partial');
        return {
          targets: [...targets.values()],
          nextPageToken: parsed.data.more && page + 1 < pageBudget ? String(page + 1) : null,
          isPartial
        };
      },
      webhookRegister: async ctx => {
        const target = targetSchema.safeParse(ctx.input.webhookTargetPayload);
        if (
          !target.success ||
          targetIdentifier(target.data) !== ctx.input.webhookTargetIdentifier
        ) {
          throw pagerDutyServiceError('Invalid PagerDuty service target.');
        }
        const url = webhookUrlSchema.safeParse(ctx.input.webhookUrl);
        if (!url.success)
          throw pagerDutyServiceError('PagerDuty requires an HTTPS callback URL.');
        const region = ctx.config.region;
        const client = new PagerDutyClient({ ...ctx.auth, region });
        if ((await verifyTarget(client, region, target.data)) !== target.data.accountHost) {
          throw pagerDutyServiceError(
            'The PagerDuty connection does not match the discovered account.'
          );
        }
        const created = await client.createWebhookSubscription({
          deliveryUrl: url.data,
          events: [...incidentEventTypes],
          filterType: 'service_reference',
          filterId: target.data.serviceId
        });
        const hook = subscriptionSchema.safeParse(created);
        if (
          !hook.success ||
          hook.data.delivery_method.url !== url.data ||
          hook.data.delivery_method.temporarily_disabled ||
          hook.data.filter.id !== target.data.serviceId ||
          hook.data.events.length !== incidentEventTypes.length ||
          !incidentEventTypes.every(event => hook.data.events.includes(event))
        ) {
          const id = resourceIdSchema.safeParse(created?.id);
          if (id.success) {
            await client.deleteWebhookSubscription(id.data);
          } else {
            ctx.warn('pagerduty_webhook_create_response_missing_subscription_id');
          }
          throw pagerDutyServiceError(
            'PagerDuty returned an unexpected webhook subscription.'
          );
        }
        return {
          webhookRegistrationIdentifier: hook.data.id,
          webhookRegistrationPayload: {
            ...target.data,
            subscriptionId: hook.data.id,
            webhookUrl: url.data,
            secret: hook.data.delivery_method.secret
          }
        };
      },
      webhookUnregister: async ctx => {
        const saved = savedSchema.safeParse(ctx.input.webhookRegistrationPayload);
        if (!saved.success)
          throw pagerDutyServiceError('Invalid saved PagerDuty subscription.');
        const region = ctx.config.region;
        const client = new PagerDutyClient({ ...ctx.auth, region });
        // The account subdomain can change, so only the service ID is checked here.
        await verifyTarget(client, region, saved.data);
        if (!(await hasSubscription(client, saved.data))) return;
        try {
          await client.deleteWebhookSubscription(saved.data.subscriptionId);
        } catch (error) {
          if (status(error) !== 404 || (await hasSubscription(client, saved.data)))
            throw error;
        }
      }
    },
    process: async ctx => {
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `pagerduty_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = savedSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST') return skip('method_not_allowed', 405, { Allow: 'POST' });
      const signatures = (request.headers.get('x-pagerduty-signature') ?? '')
        .split(',')
        .map(signature => signature.trim())
        .filter(signature => /^v1=[a-f0-9]{64}$/.test(signature));
      if (!signatures.length) return skip('signature_invalid', 401);
      const raw = new Uint8Array(await request.arrayBuffer());
      if (
        !signatures.some(signature =>
          verifyHmacSignature({
            secret: saved.data.secret,
            signature,
            payload: raw,
            digest: 'hex',
            prefix: 'v1='
          })
        )
      )
        return skip('signature_invalid', 401);
      if (request.headers.get('x-webhook-subscription') !== saved.data.subscriptionId) {
        // This value is undocumented, and the subscription's own secret already matched.
        ctx.warn('pagerduty_webhook_subscription_mismatch');
      }
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('body_invalid', 400);
      }
      const envelope = webhookEnvelopeSchema.safeParse(body);
      if (!envelope.success) return skip('event_invalid', 400);
      const event = envelope.data.event;
      // PagerDuty signs the occurrence time, but provides no separately signed delivery time.
      // Allow its documented 48-hour retry period and additional time for queued deliveries.
      const age = Date.now() - Date.parse(event.occurred_at);
      if (age < -300_000 || age > 7 * day) return skip('event_outside_replay_window', 401);
      const response = { status: 202, body: '' };
      if (event.event_type === 'pagey.ping') {
        return event.resource_type === 'pagey' && event.data.type === 'ping'
          ? { events: [], response }
          : skip('event_invalid', 400);
      }
      if (!incidentEventTypes.some(type => type === event.event_type)) {
        return skip('event_unsupported', 200);
      }
      const incident = incidentEventSchema.safeParse(event);
      if (!incident.success) return skip('event_invalid', 400);
      if (incident.data.data.service.id !== saved.data.serviceId) {
        return skip('service_mismatch', 403);
      }
      return {
        events: [
          {
            payload: incident.data,
            idempotencyKey: `${targetIdentifier(saved.data)}:${incident.data.id}`,
            matchers: [] // Automatic webhooks route by service subscription.
          }
        ],
        response
      };
    }
  })
  .routingMatchers(async () => []) // Automatic webhooks route by service subscription.
  .build();

const outputSchema = z.object({
  eventId: z.string(),
  occurredAt: z.iso.datetime({ offset: true }),
  incidentId: resourceIdSchema,
  serviceId: resourceIdSchema,
  incidentNumber: z.number().int().positive(),
  title: z.string(),
  status: z.string(),
  urgency: z.string().optional(),
  incidentUrl: z.url()
});

function incidentTrigger(type: (typeof incidentEventTypes)[number], name: string) {
  const input = incidentEventSchema.extend({ event_type: z.literal(type) });
  return SlateTrigger.create(spec, {
    key: type.replace('.', '_'),
    name,
    description: `Receive an event when a PagerDuty incident is ${type.slice('incident.'.length)}.`
  })
    .triggerGroup(incidentEvents)
    .input(input)
    .output(outputSchema)
    .eventAttributes(['incidentId', 'serviceId', 'status', 'urgency'])
    .matches(payload => input.safeParse(payload).success)
    .map(async ({ input: event }) => ({
      type: event.event_type,
      id: event.id,
      output: {
        eventId: event.id,
        occurredAt: event.occurred_at,
        incidentId: event.data.id,
        serviceId: event.data.service.id,
        incidentNumber: event.data.number,
        title: event.data.title,
        status: event.data.status,
        urgency: event.data.urgency,
        incidentUrl: event.data.html_url
      }
    }))
    .build();
}

export let incidentTriggers = [
  incidentTrigger('incident.triggered', 'Incident Triggered'),
  incidentTrigger('incident.acknowledged', 'Incident Acknowledged'),
  incidentTrigger('incident.resolved', 'Incident Resolved')
];
