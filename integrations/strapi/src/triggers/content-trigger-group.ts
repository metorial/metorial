import { createHash } from 'node:crypto';
import { SlateTrigger, skipWebhook, timingSafeStringEqual, triggerGroup } from 'slates';
import { z } from 'zod';
import { baseUrl, connection, invalid, record } from '../lib/connection';
import { webhookMatcher, webhookSecret } from '../lib/webhook-identity';
import { spec } from '../spec';
import {
  entryEvent,
  entryTypes,
  envelope,
  eventSchema,
  mediaEvent,
  mediaTypes
} from './event-schemas';

const userConfig = z.object({
  instanceUrl: z.url().meta({
    title: 'Instance URL',
    description: 'Exact Strapi connection URL, including any deployment path prefix.'
  }),
  webhookSecret
});
const registration = userConfig.refine(value => {
  try {
    return baseUrl(value.instanceUrl) === value.instanceUrl;
  } catch {
    return false;
  }
});
const isEntry = new Set<string>(entryTypes);
const isMedia = new Set<string>(mediaTypes);

export const contentEvents = triggerGroup(spec, {
  key: 'content_events',
  name: 'Content Events',
  description: 'Receives entry and media changes from a configured Strapi instance.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: userConfig,
      fullConfigSchema: registration,
      setup: async ctx => ({
        partialWebhookRegistrationPayload: {},
        webhookSetupDocument: [
          '1. Generate a unique 32-byte random secret in lowercase hex (for example `openssl rand -hex 32`). Use the same secret in this setup and in the credentials of each Strapi connection that should receive these events.',
          '2. Complete this setup before saving or testing the URL. The URL rejects requests until setup is complete.',
          `3. In the Strapi admin panel, open **Settings → Webhooks**, add a webhook at \`${ctx.input.webhookUrl}\`, and choose the entry and media events you want to receive.`,
          '4. Add `Authorization: Bearer <secret>` and `X-Webhook-Instance: <instance-url>` as webhook headers. Use the same normalized instance URL as your connection, including any deployment path prefix and without a trailing slash. Save the webhook and use **Trigger** to test.',
          '5. To stop deliveries, disable or delete the hook in Strapi. For rotation, update the registration, connection credentials, and webhook headers together.'
        ].join('\n')
      }),
      finish: async ctx => {
        const merged = userConfig.safeParse({
          ...ctx.input.partialWebhookRegistrationPayload,
          ...ctx.input.userWebhookRegistrationPayload
        });
        if (!merged.success)
          throw invalid(
            'Provide an instance URL and a dedicated 64-character hexadecimal webhook secret.'
          );
        return {
          webhookRegistrationPayload: {
            ...merged.data,
            instanceUrl: baseUrl(merged.data.instanceUrl)
          }
        };
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `strapi_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      if (
        !timingSafeStringEqual(
          `Bearer ${saved.data.webhookSecret}`,
          request.headers.get('authorization')
        )
      )
        return skip('secret_invalid', 401);
      if (request.headers.get('x-webhook-instance') !== saved.data.instanceUrl)
        return skip('instance_mismatch', 403);
      let raw: ArrayBuffer;
      let json: unknown;
      try {
        raw = await request.arrayBuffer();
        json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('json_invalid', 400);
      }
      const metadata = envelope.safeParse(json);
      if (!metadata.success || !record(json)) return skip('envelope_invalid', 400);
      const { event } = metadata.data;
      if (request.headers.get('x-strapi-event') !== event) return skip('event_mismatch', 400);
      if (event === 'trigger-test') return { events: [], response: { status: 200, body: '' } };
      const entry = isEntry.has(event);
      if (!entry && !isMedia.has(event)) return skip('event_unsupported', 200);
      const resource = entry ? json.entry : json.media;
      const id = createHash('sha256').update(new Uint8Array(raw)).digest('hex');
      if (!record(resource)) return skip('event_invalid', 400);
      const recordId =
        entry && typeof resource.documentId === 'string'
          ? resource.documentId
          : typeof resource.id === 'number'
            ? String(resource.id)
            : undefined;
      const payload = eventSchema.safeParse({
        ...json,
        id,
        recordId,
        instanceUrl: saved.data.instanceUrl
      });
      if (!payload.success) return skip('event_invalid', 400);
      return {
        events: [
          {
            payload: payload.data,
            matchers: [webhookMatcher(saved.data.instanceUrl, saved.data.webhookSecret)],
            idempotencyKey: id
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx => {
    const secret = webhookSecret.safeParse(ctx.auth.webhookSecret);
    if (!secret.success) return [];
    return [webhookMatcher(connection(ctx.auth, ctx.config).baseUrl, secret.data)];
  })
  .build();

export const entryEvents = SlateTrigger.create(spec, {
  key: 'entry_events',
  name: 'Entry Events'
})
  .triggerGroup(contentEvents)
  .input(entryEvent)
  .output(entryEvent)
  .eventAttributes(['instanceUrl', 'recordId', 'model', 'event'])
  .matches(payload => entryEvent.safeParse(payload).success)
  .map(async ctx => ({ type: ctx.input.event, id: ctx.input.id, output: ctx.input }))
  .build();

export const mediaEvents = SlateTrigger.create(spec, {
  key: 'media_events',
  name: 'Media Events'
})
  .triggerGroup(contentEvents)
  .input(mediaEvent)
  .output(mediaEvent)
  .eventAttributes(['instanceUrl', 'recordId', 'event'])
  .matches(payload => mediaEvent.safeParse(payload).success)
  .map(async ctx => ({ type: ctx.input.event, id: ctx.input.id, output: ctx.input }))
  .build();
