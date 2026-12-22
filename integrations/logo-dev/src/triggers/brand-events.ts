import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { LogoDevClient } from '../lib/client';
import { spec } from '../spec';

const types = ['brand.updated', 'brand.indexed'] as const;
const isoTimestamp = z.iso.datetime({ offset: true });
const opaqueId = z
  .string()
  .regex(/^[A-Za-z0-9_-]+$/)
  .max(256);
const target = z.object({ credentialId: z.string().regex(/^[a-f0-9]{64}$/) });
const endpointId = opaqueId;
const httpsUrl = z.url({ protocol: /^https$/ }).refine(value => {
  const url = new URL(value);
  return !url.username && !url.password && !url.hash;
});
const secretSchema = z
  .string()
  .regex(/^whsec_[A-Za-z0-9+/]+={0,2}$/)
  .refine(secret => Buffer.from(secret.slice(6), 'base64').length >= 16);
const saved = target.extend({ endpointId, url: httpsUrl, secret: secretSchema });
const endpoint = z.object({
  object: z.literal('webhook_endpoint'),
  id: endpointId,
  url: httpsUrl,
  disabled: z.boolean(),
  filter_types: z.array(z.string())
});
const endpointEnvelope = z.object({ data: endpoint });
const endpointList = z.object({ data: z.array(z.object({ id: endpointId })) });
const secretEnvelope = z.object({
  data: z.object({ object: z.literal('webhook_endpoint_secret'), key: secretSchema })
});
const baseEvent = z.object({
  object: z.literal('event'),
  id: opaqueId,
  type: z.string().min(1),
  created_at: isoTimestamp,
  data: z.record(z.string(), z.unknown())
});
const updated = baseEvent.extend({
  type: z.literal('brand.updated'),
  data: z.object({ brand_id: opaqueId, changed_attributes: z.array(z.string()) })
});
const indexed = baseEvent.extend({
  type: z.literal('brand.indexed'),
  data: z
    .object({
      request_id: opaqueId,
      status: z.enum(['ready', 'not_found']),
      brand_id: opaqueId.optional(),
      resolution: z
        .object({
          type: z.string(),
          value: z.string(),
          method: z.string(),
          context: z.record(z.string(), z.unknown())
        })
        .passthrough()
    })
    .refine(data => (data.status === 'ready' ? !!data.brand_id : !data.brand_id))
});
const fingerprint = (token: string) => createHash('sha256').update(token).digest('hex');
const targetIdentifier = (credentialId: string) => `logo-dev:${credentialId}`;
const api = (token: string | undefined) => {
  if (!token?.trim()) throw createApiServiceError('Connect a Logo.dev secret key.');
  return new LogoDevClient(token);
};
const endpointMatches = (remote: z.infer<typeof endpoint>, url: string) =>
  new URL(remote.url).href === new URL(url).href;
const configured = (remote: z.infer<typeof endpoint>, url: string) =>
  endpointMatches(remote, url) &&
  !remote.disabled &&
  remote.filter_types.length === types.length &&
  types.every(type => remote.filter_types.includes(type));
const readEndpoints = async (client: LogoDevClient) =>
  parseWithServiceError(
    endpointList,
    await client.listWebhookEndpoints(),
    'Logo.dev returned an invalid webhook endpoint list.'
  ).data;

export const brandEvents = triggerGroup(spec, {
  key: 'brand_events',
  name: 'Brand Events',
  description:
    'Receive changes to subscribed brands and the results of pending brand lookups.',
  eventSchema: baseEvent
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken != null)
          throw createApiServiceError('Logo.dev webhook targets do not support page tokens.');
        const token = ctx.auth?.token;
        if (!token?.trim()) return { targets: [], nextPageToken: null };
        try {
          await readEndpoints(api(token));
        } catch (error) {
          if (getUpstreamErrorStatus(error) === 403)
            return { targets: [], nextPageToken: null };
          throw error;
        }
        // Logo.dev does not expose a stable team ID. Do not share endpoints across credentials.
        const credentialId = fingerprint(token);
        return {
          targets: [
            {
              webhookTargetIdentifier: targetIdentifier(credentialId),
              webhookTargetPayload: { credentialId },
              targetOwnership: 'single_user' as const,
              name: 'Logo.dev team brand events',
              metadata: {}
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const token = ctx.auth?.token;
        if (!token?.trim()) throw createApiServiceError('Connect a Logo.dev secret key.');
        const client = api(token);
        const { credentialId } = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Logo.dev webhook target.'
        );
        if (
          credentialId !== fingerprint(token) ||
          targetIdentifier(credentialId) !== ctx.input.webhookTargetIdentifier
        )
          throw createApiServiceError(
            'The Logo.dev webhook target does not match the current secret key.'
          );
        const url = parseWithServiceError(
          httpsUrl,
          ctx.input.webhookUrl,
          'Logo.dev requires an HTTPS webhook URL.'
        );
        const response = await client.createWebhookEndpoint(url, types);
        const id = parseWithServiceError(
          z.object({ data: z.object({ id: endpointId }) }),
          response,
          'Logo.dev did not return a webhook endpoint ID.'
        ).data.id;
        try {
          const remote = parseWithServiceError(
            endpointEnvelope,
            response,
            'Logo.dev returned invalid webhook endpoint settings.'
          ).data;
          if (!configured(remote, url))
            throw createApiServiceError(
              'Logo.dev returned unexpected webhook endpoint settings.'
            );
          const { key: secret } = parseWithServiceError(
            secretEnvelope,
            await client.getWebhookEndpointSecret(id),
            'Logo.dev did not return a valid webhook signing secret.'
          ).data;
          return {
            webhookRegistrationIdentifier: id,
            webhookRegistrationPayload: { credentialId, endpointId: id, url, secret }
          };
        } catch (error) {
          await client.deleteWebhookEndpoint(id);
          throw error;
        }
      },
      webhookUnregister: async ctx => {
        const registration = parseWithServiceError(
          saved,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Logo.dev webhook registration.'
        );
        const token = ctx.auth?.token;
        if (!token?.trim()) throw createApiServiceError('Connect a Logo.dev secret key.');
        const client = api(token);
        try {
          const { data } = parseWithServiceError(
            endpointEnvelope,
            await client.getWebhookEndpoint(registration.endpointId),
            'Logo.dev returned invalid webhook endpoint settings.'
          );
          if (data.id !== registration.endpointId || !endpointMatches(data, registration.url))
            throw createApiServiceError(
              'The Logo.dev endpoint no longer matches the saved registration.'
            );
          await client.deleteWebhookEndpoint(registration.endpointId);
        } catch (error) {
          if (
            getUpstreamErrorStatus(error) !== 404 ||
            fingerprint(token) !== registration.credentialId
          )
            throw error;
          const endpoints = await readEndpoints(client);
          if (endpoints.some(item => item.id === registration.endpointId)) throw error;
        }
      }
    },
    process: async ctx => {
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn(`logo_dev_webhook_${reason}`);
        return skipWebhook(`logo_dev_webhook_${reason}`, { status, headers, body: '' });
      };
      const registration = saved.safeParse(ctx.input.webhookRegistrationPayload);
      if (!registration.success) return skip('registration_invalid', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const messageId = request.headers.get('webhook-id');
      const timestamp = request.headers.get('webhook-timestamp');
      const header = request.headers.get('webhook-signature');
      if (!messageId || !timestamp || !header) return skip('signature_missing', 401);
      if (!opaqueId.safeParse(messageId).success || !/^\d{1,12}$/.test(timestamp))
        return skip('signature_malformed', 401);
      if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300)
        return skip('timestamp_outside_window', 401);
      const signatures = header
        .split(/\s+/)
        .filter(value => /^v1,[A-Za-z0-9+/]{43}=$/.test(value));
      if (!signatures.length) return skip('signature_malformed', 401);
      const raw = Buffer.from(await request.arrayBuffer());
      const payload = Buffer.concat([Buffer.from(`${messageId}.${timestamp}.`), raw]);
      // The endpoint-specific key is the documented recipient binding; payloads have no endpoint ID.
      const secret = Buffer.from(registration.data.secret.slice(6), 'base64');
      if (
        !signatures.some(signature =>
          verifyHmacSignature({ secret, signature, digest: 'base64', payload, prefix: 'v1,' })
        )
      )
        return skip('signature_invalid', 401);
      let json: unknown;
      try {
        json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('json_invalid', 400);
      }
      const envelope = baseEvent.safeParse(json);
      if (!envelope.success) return skip('envelope_invalid', 400);
      const parser =
        envelope.data.type === 'brand.updated'
          ? updated
          : envelope.data.type === 'brand.indexed'
            ? indexed
            : null;
      if (!parser) return skip('event_unsupported', 200);
      const event = parser.safeParse(envelope.data);
      if (!event.success) return skip('event_invalid', 400);
      return {
        events: [{ payload: event.data, matchers: [], idempotencyKey: event.data.id }],
        response: { status: 200, body: '' }
      };
    }
  })
  // Automatic endpoints route by target subscription, not payload matchers.
  .routingMatchers(async () => [])
  .build();

const output = z.object({ eventId: opaqueId, occurredAt: isoTimestamp });
const updatedOutput = output.extend({
  brandId: opaqueId,
  changedAttributes: z.array(z.string())
});
const indexedOutput = output.extend({
  requestId: opaqueId,
  status: z.enum(['ready', 'not_found']),
  brandId: opaqueId.nullable(),
  resolution: indexed.shape.data.shape.resolution
});

export const brandUpdated = SlateTrigger.create(spec, {
  key: 'brand_updated',
  name: 'Brand Updated'
})
  .triggerGroup(brandEvents)
  .input(updated)
  .output(updatedOutput)
  .eventAttributes(['brandId'])
  .matches(payload => updated.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: input.type,
    id: input.id,
    output: {
      eventId: input.id,
      occurredAt: input.created_at,
      brandId: input.data.brand_id,
      changedAttributes: input.data.changed_attributes
    }
  }))
  .build();

export const brandIndexed = SlateTrigger.create(spec, {
  key: 'brand_indexed',
  name: 'Brand Indexed'
})
  .triggerGroup(brandEvents)
  .input(indexed)
  .output(indexedOutput)
  .eventAttributes(['brandId', 'requestId', 'status'])
  .matches(payload => indexed.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: input.type,
    id: input.id,
    output: {
      eventId: input.id,
      occurredAt: input.created_at,
      requestId: input.data.request_id,
      status: input.data.status,
      brandId: input.data.brand_id ?? null,
      resolution: input.data.resolution
    }
  }))
  .build();
