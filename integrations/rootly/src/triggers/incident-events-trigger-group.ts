import { Buffer } from 'node:buffer';
import { randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const types = ['incident.created', 'incident.updated', 'incident.resolved'] as const;
const kind = z.enum(types);
const text = z.string().min(1);
const organization = z.object({ id: z.number().int().positive(), name: text });
const target = z.object({ organizationId: organization.shape.id });
const endpointId = z.string().regex(/^[A-Za-z0-9_-]+$/);
const registration = target.extend({
  endpointId,
  secret: z.string().regex(/^[a-f0-9]{64}$/)
});
const endpoint = z.object({
  id: endpointId,
  type: z.literal('webhooks_endpoints'),
  attributes: z.object({
    name: text,
    url: text,
    event_types: z.array(kind),
    enabled: z.literal(true),
    secret: text
  })
});
const envelope = z.object({ event: z.object({ id: text, type: text, issued_at: text }) });
const eventSchema = envelope.extend({
  event: envelope.shape.event.extend({ type: kind }),
  data: z
    .object({
      id: text,
      title: text,
      status: text,
      private: z.literal(false),
      sequential_id: z.number().int().optional(),
      url: z.string().optional()
    })
    .passthrough()
});
const output = z.object({
  incidentId: text,
  status: text,
  issuedAt: text,
  incident: eventSchema.shape.data
});
const targetIdentifier = (id: number) => `rootly:${id}`;
const getOrganization = async (client: Client) => {
  const identity = await client.getCurrentUser();
  const result = organization.safeParse(
    Array.isArray(identity.data) ? undefined : identity.data.attributes.organization
  );
  if (!result.success)
    throw createApiServiceError(
      'Could not identify the Rootly organization for this API key.'
    );
  return result.data;
};
const clientWith = (token?: string) => {
  if (!token)
    throw createApiServiceError(
      'Connect a Rootly API key with permission to manage outgoing webhooks.'
    );
  return new Client({ token });
};

// Name filters can return more than one page. Require exactly one visible name + URL
// match before deleting anything after an ambiguous create.
const recoverCreatedEndpoint = async (client: Client, name: string, url: string) => {
  const seen = new Set<string>();
  const matchingIds = new Set<string>();
  for (let page = 1; page <= 5; page++) {
    const result = await client.listWebhookEndpoints(page, 100, name);
    if (result.meta.current_page !== page) return undefined;
    for (const resource of result.data) {
      if (seen.has(resource.id)) return undefined;
      seen.add(resource.id);
      if (
        resource.type === 'webhooks_endpoints' &&
        resource.attributes.name === name &&
        resource.attributes.url === url &&
        endpointId.safeParse(resource.id).success
      )
        matchingIds.add(resource.id);
    }
    if (!result.meta.next_page && !result.links.next)
      return matchingIds.size === 1 &&
        seen.size === result.meta.total_count &&
        page >= result.meta.total_pages
        ? [...matchingIds][0]
        : undefined;
    if (result.meta.next_page !== page + 1) return undefined;
  }
  return undefined;
};

export const incidentEvents = triggerGroup(spec, {
  key: 'incident_events',
  name: 'Incident Events',
  description: 'Creation, updates, and resolution of non-private Rootly incidents.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw createApiServiceError('Invalid Rootly target page token.');
        const client = clientWith(ctx.auth?.token);
        const org = await getOrganization(client);
        try {
          await client.listWebhookEndpoints();
        } catch (error) {
          if ([403, 404].includes(getUpstreamErrorStatus(error) ?? 0))
            return { targets: [], nextPageToken: null };
          throw error;
        }
        return {
          targets: [
            {
              webhookTargetIdentifier: targetIdentifier(org.id),
              webhookTargetPayload: { organizationId: org.id },
              targetOwnership: 'single_user',
              name: org.name,
              metadata: { organizationId: org.id }
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const wanted = target.safeParse(ctx.input.webhookTargetPayload);
        if (
          !wanted.success ||
          ctx.input.webhookTargetIdentifier !== targetIdentifier(wanted.data.organizationId)
        )
          throw createApiServiceError('Invalid Rootly webhook target.');
        const url = z.url({ protocol: /^https$/ }).safeParse(ctx.input.webhookUrl);
        if (!url.success || new URL(url.data).username || new URL(url.data).password)
          throw createApiServiceError('Rootly requires an HTTPS webhook URL.');
        const client = clientWith(ctx.auth?.token);
        if ((await getOrganization(client)).id !== wanted.data.organizationId)
          throw createApiServiceError(
            'The Rootly API key belongs to a different organization.'
          );
        const secret = randomBytes(32).toString('hex');
        const name = `Incident callbacks ${randomBytes(12).toString('hex')}`;
        let id: string;
        try {
          const created = await client.createWebhookEndpoint({
            name,
            url: url.data,
            secret,
            enabled: true,
            event_types: [...types]
          });
          const parsed = endpointId.safeParse(created.data?.id);
          if (!parsed.success)
            throw createApiServiceError('Rootly did not return a webhook endpoint ID.');
          id = parsed.data;
        } catch (error) {
          const status = getUpstreamErrorStatus(error);
          // Explicit rejections cannot have created the endpoint; timeouts and
          // malformed or ambiguous responses may have persisted the write.
          if (status !== undefined && status >= 400 && status < 500 && status !== 408)
            throw error;
          try {
            const recovered = await recoverCreatedEndpoint(client, name, url.data);
            if (!recovered)
              throw createApiServiceError('Could not identify the endpoint in Rootly.');
            await client.deleteWebhookEndpoint(recovered);
          } catch {
            throw createApiServiceError(
              `Rootly did not confirm webhook creation or cleanup. Check Settings → Webhooks for "${name}".`,
              { reason: 'rootly_webhook_create_unconfirmed' }
            );
          }
          throw error;
        }
        try {
          const { data } = await client.getWebhookEndpoint(id);
          const hook = endpoint.safeParse(data);
          if (
            !hook.success ||
            hook.data.id !== id ||
            hook.data.attributes.name !== name ||
            hook.data.attributes.url !== url.data ||
            hook.data.attributes.event_types.length !== types.length ||
            !types.every(type => hook.data.attributes.event_types.includes(type)) ||
            hook.data.attributes.secret !== secret
          )
            throw createApiServiceError(
              'Rootly returned an unexpected webhook configuration.'
            );
        } catch (error) {
          try {
            await client.deleteWebhookEndpoint(id);
          } catch {
            throw createApiServiceError(
              `Rootly did not confirm cleanup of the unverified webhook. Check Settings → Webhooks for "${name}".`,
              { reason: 'rootly_webhook_cleanup_unconfirmed' }
            );
          }
          throw error;
        }
        return {
          webhookRegistrationIdentifier: id,
          webhookRegistrationPayload: { ...wanted.data, endpointId: id, secret }
        };
      },
      webhookUnregister: async ctx => {
        const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
        if (!saved.success)
          throw createApiServiceError('Invalid saved Rootly webhook registration.');
        const client = clientWith(ctx.auth?.token);
        if ((await getOrganization(client)).id !== saved.data.organizationId)
          throw createApiServiceError(
            'The Rootly API key belongs to a different organization.'
          );
        // Both GET and DELETE return 404 for hidden endpoints, which are also
        // omitted from LIST. Only a successful DELETE confirms removal.
        await client.deleteWebhookEndpoint(saved.data.endpointId);
      }
    },
    // https://docs.rootly.com/configuration/webhooks#verifying-webhook-signatures
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (reason: string, code: number, headers?: Record<string, string>) => {
        const key = `rootly_webhook_${reason}`;
        ctx.warn(key);
        return skipWebhook(key, { status: code, headers, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST') return reject('method_invalid', 405, { Allow: 'POST' });
      const header = /^t=(\d{1,12}),v1=([a-f0-9]{64})$/.exec(
        request.headers.get('x-rootly-signature') ?? ''
      );
      if (!header?.[1] || !header[2]) return reject('signature_missing_or_malformed', 401);
      const [, timestamp, signature] = header;
      // Include the complete documented retry schedule, even if a retry reuses its signature.
      if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 600)
        return reject('timestamp_out_of_range', 401);
      const body = Buffer.from(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: saved.data.secret,
          signature,
          payload: Buffer.concat([Buffer.from(timestamp), body]),
          digest: 'hex'
        })
      )
        return reject('signature_invalid', 401);
      // Rootly does not send an endpoint ID on this envelope. Each endpoint has a
      // unique generated signing key, which binds deliveries to this registration.
      let raw: unknown;
      try {
        raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
      } catch {
        return reject('body_invalid', 400);
      }
      const parsed = envelope.safeParse(raw);
      if (!parsed.success) return reject('envelope_invalid', 400);
      if (!kind.safeParse(parsed.data.event.type).success)
        return reject('event_unsupported', 200);
      const visibility = z.object({ data: z.object({ private: z.boolean() }) }).safeParse(raw);
      if (visibility.success && visibility.data.data.private)
        return reject('incident_private', 200);
      const event = eventSchema.safeParse(raw);
      if (!event.success) return reject('event_invalid', 400);
      // The host start link and meeting passwords give control of the Zoom meeting.
      const {
        zoom_meeting_start_url: _startUrl,
        zoom_meeting_password: _password,
        zoom_meeting_pstn_password: _pstnPassword,
        zoom_meeting_h323_password: _h323Password,
        ...incident
      } = event.data.data;
      return {
        // Automatic groups route via the target subscription.
        events: [
          {
            payload: { ...event.data, data: incident },
            matchers: [],
            idempotencyKey: event.data.event.id
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => []) // Automatic subscriptions route by target.
  .build();

export const incidentTriggers = (
  [
    ['incident_created', 'Incident Created', types[0]],
    ['incident_updated', 'Incident Updated', types[1]],
    ['incident_resolved', 'Incident Resolved', types[2]]
  ] as const
).map(([key, name, type]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(incidentEvents)
    .input(eventSchema)
    .output(output)
    .eventAttributes(['incidentId', 'status'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return event.success && event.data.event.type === type;
    })
    .map(async ctx => ({
      type,
      id: ctx.input.event.id,
      output: {
        incidentId: ctx.input.data.id,
        status: ctx.input.data.status,
        issuedAt: ctx.input.event.issued_at,
        incident: ctx.input.data
      }
    }))
    .build()
);
