import { Buffer } from 'node:buffer';
import { randomBytes, randomUUID } from 'node:crypto';
import { isServiceError } from '@lowerdeck/error';
import {
  SlateTrigger,
  seenEntryKey,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import type { PostHogClient } from '../lib/client';
import { postHogServiceError } from '../lib/errors';
import { createClient } from '../lib/helpers';
import { spec } from '../spec';

const cloud = z.enum(['us', 'eu']);
const projectId = z.string().regex(/^[1-9]\d{0,15}$/);
// Destination IDs are PostHog UUIDTs and event IDs are client-supplied, so neither
// carries the RFC version and variant bits that z.uuid() requires.
// https://github.com/PostHog/posthog/blob/master/posthog/uuidt.py
const providerId = z.guid();
const name = z.string().min(1).max(200);
const selection = z.object({ eventName: name.describe('Exact PostHog event name to watch.') });
const target = selection.extend({ region: cloud, projectId });
const registration = target.extend({
  destinationId: providerId,
  callbackId: z.uuid(),
  signingSecret: z.string().regex(/^whsec_[A-Za-z0-9+/]{43}=$/)
});
const getTimestamp = (value: string) =>
  new Date(/(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? value : `${value}Z`);
const output = z.object({
  region: cloud,
  projectId,
  eventId: providerId,
  eventName: name,
  distinctId: z.string().min(1),
  timestamp: z.iso
    .datetime({ local: true, offset: true })
    .refine(value => Number.isFinite(getTimestamp(value).valueOf()))
});
// https://posthog.com/docs/data-pipelines/destinations/customizing-destinations#global-object
const delivery = z.object({
  projectId: z.union([projectId, z.int().positive()]).transform(String),
  callbackId: z.uuid(),
  eventId: output.shape.eventId,
  eventName: name,
  distinctId: output.shape.distinctId,
  timestamp: output.shape.timestamp
});
const template = 'template-webhook';
const bodyTemplate = (callbackId: string) => ({
  projectId: '{project.id}',
  // Source metadata can omit source.id. Bind the signed body to the unique configured destination.
  callbackId,
  eventId: '{event.uuid}',
  eventName: '{event.event}',
  distinctId: '{event.distinct_id}',
  timestamp: '{event.timestamp}'
});
const created = z.object({
  id: providerId,
  enabled: z.boolean(),
  type: z.literal('destination'),
  template: z.object({ id: z.literal(template) }),
  inputs_schema: z.array(z.object({ key: z.string(), secret: z.boolean().optional() })),
  inputs: z.object({
    url: z.object({ value: z.string() }),
    method: z.object({ value: z.literal('POST') }),
    headers: z.object({ value: z.record(z.string(), z.string()) }),
    signing_format: z.object({ value: z.literal('standard_webhooks') }),
    body: z.object({ value: z.record(z.string(), z.string()) })
  }),
  filters: z.object({
    source: z.literal('events').optional(),
    events: z.array(z.object({ id: z.string(), type: z.literal('events') })),
    actions: z.array(z.unknown()).max(0).nullish(),
    bytecode_error: z.string().max(0).nullish()
  })
});
const list = z.object({
  next: z.string().nullable(),
  results: z.array(z.object({ id: providerId }))
});
// PostHog declares `deleted` write-only, so a successful removal does not return it.
// https://us.posthog.com/api/schema/?format=json
const removed = z.object({ id: providerId, deleted: z.literal(true).optional() });
const targetId = (value: z.infer<typeof target>) =>
  `posthog:${JSON.stringify([value.region, value.projectId, value.eventName])}`;
const eventId = (value: z.infer<typeof output>) => {
  const utcDate = getTimestamp(value.timestamp).toISOString().slice(0, 10);
  return `posthog:${seenEntryKey(JSON.stringify([value.region, value.projectId, value.eventId, value.eventName, value.distinctId, utcDate]))}`;
};
const upstreamStatus = (error: unknown) =>
  isServiceError(error) ? Number(error.data.upstreamStatus) : undefined;

const checkProject = async (client: PostHogClient, id: string) => {
  const project = z
    .object({ id: z.int().positive(), name: z.string() })
    .safeParse(await client.getProject(id));
  if (!project.success || String(project.data.id) !== id)
    throw postHogServiceError('PostHog did not confirm the connected project.');
  return project.data.name;
};

const removeDestination = async (client: PostHogClient, id: string) => {
  try {
    const response = removed.safeParse(await client.removeWebhookDestination(id));
    if (!response.success || response.data.id !== id)
      throw postHogServiceError(
        'PostHog did not confirm removal of the callback destination.'
      );
  } catch (error) {
    if (upstreamStatus(error) !== 404) throw error;
    // Soft-deleted destinations disappear from the scoped list; a PATCH 404 alone proves nothing.
    const remaining = list.safeParse(await client.listHogFunctions({ id, limit: '1' }));
    if (!remaining.success || remaining.data.next !== null || remaining.data.results.length)
      throw error;
  }
};

export const capturedEvents = triggerGroup(spec, {
  key: 'captured_events',
  name: 'Captured Events',
  description:
    'Receive new occurrences of one exact event name in the connected PostHog project.',
  eventSchema: output,
  selectionSchema: selection
})
  // Automatic targets route through subscriptions.
  .routingMatchers(async () => [])
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken != null)
          throw postHogServiceError('PostHog event targets do not support page tokens.');
        const selected = target.safeParse({
          ...ctx.input.selection,
          projectId: ctx.config.projectId,
          region: ctx.auth.region
        });
        if (!selected.success) return { targets: [], nextPageToken: null };
        const client = createClient(ctx.config, ctx.auth);
        try {
          const projectName = await checkProject(client, selected.data.projectId);
          const eligible = list.safeParse(
            await client.listHogFunctions({ type: 'destination', limit: '1' })
          );
          if (!eligible.success)
            throw postHogServiceError('PostHog did not return valid destinations.');
          return {
            targets: [
              {
                webhookTargetIdentifier: targetId(selected.data),
                name: `${projectName}: ${selected.data.eventName}`,
                metadata: selected.data,
                webhookTargetPayload: selected.data,
                targetOwnership: 'single_user' as const
              }
            ],
            nextPageToken: null
          };
        } catch (error) {
          if ([403, 404].includes(upstreamStatus(error) ?? 0))
            return { targets: [], nextPageToken: null };
          throw error;
        }
      },
      webhookRegister: async ctx => {
        const supplied = target.safeParse(ctx.input.webhookTargetPayload);
        const actual = target.safeParse({
          ...ctx.input.selection,
          projectId: ctx.config.projectId,
          region: ctx.auth.region
        });
        if (
          !supplied.success ||
          !actual.success ||
          targetId(supplied.data) !== targetId(actual.data) ||
          ctx.input.webhookTargetIdentifier !== targetId(actual.data)
        )
          throw postHogServiceError('The selected PostHog project or event has changed.');
        const url = z.url({ protocol: /^https$/ }).safeParse(ctx.input.webhookUrl);
        if (
          !url.success ||
          /[{}]/.test(url.data) ||
          new URL(url.data).username ||
          new URL(url.data).password
        )
          throw postHogServiceError(
            'Use an HTTPS callback URL without credentials or templates.'
          );
        const client = createClient(ctx.config, ctx.auth);
        await checkProject(client, actual.data.projectId);
        const secret = `whsec_${randomBytes(32).toString('base64')}`;
        const callbackId = randomUUID();
        const configuredBody = bodyTemplate(callbackId);
        let response: unknown;
        try {
          response = await client.createWebhookDestination({
            type: 'destination',
            template_id: template,
            name: 'Event callback',
            enabled: false,
            filters: {
              source: 'events',
              events: [{ id: actual.data.eventName, type: 'events' }]
            },
            inputs: {
              url: { value: url.data },
              method: { value: 'POST' },
              headers: { value: { 'Content-Type': 'application/json' } },
              body: { value: configuredBody, templating: 'hog' },
              signing_secret: { value: secret },
              signing_format: { value: 'standard_webhooks' }
            }
          });
        } catch {
          throw postHogServiceError(
            'Could not create the PostHog callback destination. Confirm the personal API key has destination write access.'
          );
        }
        const id = z.object({ id: providerId }).safeParse(response);
        if (!id.success) throw postHogServiceError('PostHog did not return a destination ID.');
        const verify = (value: unknown, enabled: boolean) => {
          const parsed = created.safeParse(value);
          const hook = parsed.data;
          if (
            !hook ||
            hook.id !== id.data.id ||
            hook.enabled !== enabled ||
            hook.inputs.url.value !== url.data ||
            hook.inputs.headers.value['Content-Type'] !== 'application/json' ||
            hook.filters.events.length !== 1 ||
            hook.filters.events[0]?.id !== actual.data.eventName ||
            !hook.inputs_schema.some(
              input => input.key === 'signing_secret' && input.secret
            ) ||
            Object.keys(hook.inputs.body.value).length !==
              Object.keys(configuredBody).length ||
            Object.entries(configuredBody).some(
              ([key, value]) => hook.inputs.body.value[key] !== value
            )
          )
            throw postHogServiceError(
              'PostHog did not confirm the signed callback destination configuration.'
            );
        };
        try {
          verify(response, false);
          verify(await client.enableWebhookDestination(id.data.id), true);
        } catch (error) {
          await removeDestination(client, id.data.id);
          throw error;
        }
        return {
          webhookRegistrationIdentifier: id.data.id,
          webhookRegistrationPayload: {
            ...actual.data,
            destinationId: id.data.id,
            callbackId,
            signingSecret: secret
          }
        };
      },
      webhookUnregister: async ctx => {
        const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
        if (
          !saved.success ||
          saved.data.region !== ctx.auth.region ||
          (ctx.input.webhookRegistrationIdentifier &&
            ctx.input.webhookRegistrationIdentifier !== saved.data.destinationId)
        )
          throw postHogServiceError(
            'The saved PostHog registration does not match these credentials.'
          );
        const client = createClient({ projectId: saved.data.projectId }, ctx.auth);
        await checkProject(client, saved.data.projectId);
        await removeDestination(client, saved.data.destinationId);
      }
    },
    process: async ctx => {
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `posthog_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers });
      };
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST')
        return reject('method_not_allowed', 405, { allow: 'POST' });
      // https://github.com/PostHog/posthog/pull/90307
      const id = request.headers.get('webhook-id') ?? '';
      const timestamp = request.headers.get('webhook-timestamp') ?? '';
      const signatures = (request.headers.get('webhook-signature') ?? '')
        .split(' ')
        .filter(value => /^v1,[A-Za-z0-9+/]{43}=$/.test(value));
      if (!/^[\w-]{1,128}$/.test(id) || !/^\d{1,12}$/.test(timestamp) || !signatures.length)
        return reject('signature_malformed', 401);
      if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300)
        return reject('signature_stale', 401);
      const body = Buffer.from(await request.arrayBuffer());
      const signingInput = Buffer.concat([Buffer.from(`${id}.${timestamp}.`), body]);
      if (
        !signatures.some(signature =>
          verifyHmacSignature({
            secret: Buffer.from(saved.data.signingSecret.slice(6), 'base64'),
            payload: signingInput,
            signature,
            prefix: 'v1,',
            digest: 'base64'
          })
        )
      )
        return reject('signature_invalid', 401);
      let raw: unknown;
      try {
        raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
      } catch {
        return reject('body_invalid', 400);
      }
      const parsed = delivery.safeParse(raw);
      if (!parsed.success) return reject('payload_invalid', 400);
      const { callbackId, ...event } = parsed.data;
      if (event.projectId !== saved.data.projectId || callbackId !== saved.data.callbackId)
        return reject('identity_invalid', 403);
      if (event.eventName !== saved.data.eventName) return reject('event_unselected', 200);
      const payload = { ...event, region: saved.data.region };
      return {
        response: { status: 200, body: '' },
        events: [{ payload, idempotencyKey: eventId(payload), matchers: [] }]
      };
    }
  })
  .build();

export const eventCaptured = SlateTrigger.create(spec, {
  key: 'event_captured',
  name: 'Event Captured',
  description: 'An event matching the exact configured event name was captured in PostHog.'
})
  .triggerGroup(capturedEvents)
  .input(output)
  .output(output)
  .eventAttributes(['projectId', 'eventName', 'eventId'])
  .matches(value => output.safeParse(value).success)
  .map(async ctx => ({ type: 'event.captured', id: eventId(ctx.input), output: ctx.input }))
  .build();
