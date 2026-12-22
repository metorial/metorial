import { createHash } from 'node:crypto';
import {
  assertNewPageToken,
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const version = '2020-01-03';
const topics = [
  'user.created',
  'user.updated',
  'group.created',
  'group.updated',
  'event.tracked'
];
const target = 'environment';
const fingerprint = (token: string) => createHash('sha256').update(token).digest('hex');
const targetSchema = z.object({ credentialFingerprint: z.string().regex(/^[a-f0-9]{64}$/) });
const registrationSchema = targetSchema.extend({
  subscriptionId: z.string().min(1),
  url: z.url({ protocol: /^https$/ }),
  signingSecret: z.string().min(1)
});
const idSchema = z.object({ id: z.string().min(1) });
const subscriptionSchema = idSchema.extend({
  object: z.literal('webhook_subscription'),
  api_version: z.literal(version),
  disabled: z.literal(false),
  url: z.string(),
  topics: z.array(z.string()),
  secret: z.string().min(1)
});
const deleteSchema = idSchema.extend({ deleted: z.literal(true) });
const listSchema = z.object({
  data: z.array(idSchema),
  has_more: z.boolean(),
  next_page_url: z.string().nullish()
});

const eventSchema = z
  .object({
    id: z.string().min(1),
    object: z.literal('webhook_notification'),
    api_version: z.string().min(1),
    created_at: z.string().min(1),
    topic: z.string().min(1),
    data: z
      .object({
        object: z
          .object({
            id: z.string().min(1),
            object: z.string().min(1)
          })
          .passthrough(),
        previous_attributes: z.record(z.string(), z.unknown()).optional(),
        updated_attributes: z.record(z.string(), z.unknown()).optional()
      })
      .passthrough()
  })
  .passthrough();

const events = [
  ['user_created', 'User Created', 'user.created', 'user'],
  ['user_updated', 'User Updated', 'user.updated', 'user'],
  ['group_created', 'Group Created', 'group.created', 'group'],
  ['group_updated', 'Group Updated', 'group.updated', 'group'],
  ['event_tracked', 'Event Tracked', 'event.tracked', 'event']
] as const;
const topicMatches = (topic: string, type: string) =>
  topic === type || (type === 'event.tracked' && /^event\.tracked\..+$/.test(topic));

async function confirmAbsent(client: Client, id: string) {
  let startingAfter: string | undefined;
  const seen = new Set<string>();
  const fail = () =>
    createApiServiceError('Could not confirm removal of the Userflow webhook.');
  for (let page = 0; page < 10; page++) {
    const list = parseWithServiceError(
      listSchema,
      await client.listWebhookSubscriptions({ limit: 100, startingAfter }),
      'Userflow returned an invalid webhook subscription list.'
    );
    if (list.data.some(webhook => webhook.id === id)) throw fail();
    if (!list.has_more) return;
    const next =
      list.next_page_url && URL.canParse(list.next_page_url, 'https://api.userflow.com')
        ? new URL(list.next_page_url, 'https://api.userflow.com')
        : null;
    startingAfter =
      next?.pathname === '/webhook_subscriptions'
        ? (next.searchParams.get('starting_after') ?? undefined)
        : undefined;
    if (!startingAfter) throw fail();
    assertNewPageToken(seen, startingAfter, fail);
  }
  throw fail();
}

async function removeSubscription(client: Client, id: string) {
  const result = parseWithServiceError(
    deleteSchema,
    await client.deleteWebhookSubscription(id),
    'Userflow did not confirm deletion of the webhook subscription.'
  );
  if (result.id !== id)
    throw createApiServiceError('Userflow confirmed deletion of a different subscription.');
}

export const activity = triggerGroup(spec, {
  key: 'activity',
  name: 'User, Group, and Tracked Activity',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw createApiServiceError('Invalid Userflow target page token.');
        // The Users API key identifies one environment but does not expose its ID.
        // Isolate subscriptions per connection; never use an API token as a target ID.
        return {
          targets: [
            {
              webhookTargetIdentifier: target,
              name: 'Connected Userflow environment',
              metadata: {},
              webhookTargetPayload: { credentialFingerprint: fingerprint(ctx.auth.token) },
              targetOwnership: 'single_user'
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const { webhookTargetIdentifier, webhookTargetPayload, webhookUrl } = ctx.input;
        const discovered = parseWithServiceError(
          targetSchema,
          webhookTargetPayload,
          'Invalid Userflow webhook target.'
        );
        if (
          webhookTargetIdentifier !== target ||
          discovered.credentialFingerprint !== fingerprint(ctx.auth.token)
        )
          throw createApiServiceError(
            'The Userflow credential changed after webhook discovery.'
          );
        const url = parseWithServiceError(
          registrationSchema.shape.url,
          webhookUrl,
          'Userflow requires an HTTPS webhook URL.'
        );
        const client = new Client(ctx.auth);
        const created = await client.createWebhookSubscription({
          url,
          topics,
          apiVersion: version
        });
        const checked = subscriptionSchema.safeParse(created);
        if (
          !checked.success ||
          checked.data.url !== url ||
          checked.data.topics.length !== topics.length ||
          !topics.every(topic => checked.data.topics.includes(topic))
        ) {
          const identifiable = idSchema.safeParse(created);
          if (identifiable.success) await removeSubscription(client, identifiable.data.id);
          throw createApiServiceError(
            'Userflow returned a webhook that did not match the requested configuration.'
          );
        }
        return {
          webhookRegistrationIdentifier: checked.data.id,
          webhookRegistrationPayload: {
            ...discovered,
            subscriptionId: checked.data.id,
            url,
            signingSecret: checked.data.secret
          }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registrationSchema,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Userflow webhook registration.'
        );
        const client = new Client(ctx.auth);
        try {
          const current = await client.getWebhookSubscription(saved.subscriptionId);
          if (current.id !== saved.subscriptionId || current.url !== saved.url)
            throw createApiServiceError(
              'The Userflow webhook no longer matches the saved registration.'
            );
          await removeSubscription(client, saved.subscriptionId);
        } catch (error) {
          // Another credential may remove the hook if its GET confirms ownership.
          // An empty list under an unrelated environment does not prove removal.
          if (
            getUpstreamErrorStatus(error) !== 404 ||
            fingerprint(ctx.auth.token) !== saved.credentialFingerprint
          )
            throw error;
          await confirmAbsent(client, saved.subscriptionId);
        }
      }
    },
    process: async ctx => {
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn({ message: 'Userflow webhook delivery ignored', reason });
        return skipWebhook(`userflow_webhook_${reason}`, { status, headers, body: '' });
      };
      const saved = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST')
        return reject('method_not_allowed', 405, { Allow: 'POST' });
      const header = request.headers.get('userflow-signature');
      if (!header) return reject('signature_missing', 400);
      const parts = /^t=(\d{1,12}),\s*v1=([a-f0-9]{64})$/.exec(header);
      if (!parts) return reject('signature_invalid', 400);
      const [, timestamp, signature] = parts;
      if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300)
        return reject('request_stale', 400);
      const raw = Buffer.from(await request.arrayBuffer());
      // Userflow issues a unique secret to each subscription. Its notification
      // envelope does not carry a subscription or environment ID.
      if (
        !verifyHmacSignature({
          secret: saved.data.signingSecret,
          signature: signature!,
          payload: Buffer.concat([Buffer.from(`${timestamp}.`), raw]),
          digest: 'hex'
        })
      )
        return reject('signature_invalid', 400);
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return reject('json_invalid', 400);
      }
      const event = eventSchema.safeParse(body);
      if (!event.success) return reject('envelope_invalid', 400);
      if (event.data.api_version !== version) return reject('version_mismatch', 403);
      const supported = events.find(([, , topic]) => topicMatches(event.data.topic, topic));
      if (!supported) return reject('event_unsupported', 200);
      if (event.data.data.object.object !== supported[3])
        return reject('resource_type_invalid', 400);
      // Automatic subscriptions route by target and do not use matchers.
      return {
        events: [{ payload: event.data, matchers: [], idempotencyKey: event.data.id }],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => [])
  .build();

const outputSchema = z.object({
  eventId: z.string(),
  topic: z.string(),
  resourceId: z.string(),
  createdAt: z.string(),
  payload: eventSchema
});

export const activityTriggers = events.map(([key, name, type, resource]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(activity)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['topic', 'resourceId'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return (
        event.success &&
        event.data.api_version === version &&
        topicMatches(event.data.topic, type) &&
        event.data.data.object.object === resource
      );
    })
    .map(async ctx => ({
      type,
      id: ctx.input.id,
      output: {
        eventId: ctx.input.id,
        topic: ctx.input.topic,
        resourceId: ctx.input.data.object.id,
        createdAt: ctx.input.created_at,
        payload: ctx.input
      }
    }))
    .build()
);
