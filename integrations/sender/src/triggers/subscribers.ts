import { createHash, createHmac, randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { senderPreviousSigningSecretSchema } from '../auth';
import { Client } from '../lib/client';
import { spec } from '../spec';

const topicSchema = z.enum([
  'subscribers/new',
  'subscribers/updated',
  'subscribers/unsubscribed'
]);
const topics = [
  ['subscribers/new', 'subscriber_created', 'Subscriber Created', 'subscriber.created'],
  ['subscribers/updated', 'subscriber_updated', 'Subscriber Updated', 'subscriber.updated'],
  [
    'subscribers/unsubscribed',
    'subscriber_unsubscribed',
    'Subscriber Unsubscribed',
    'subscriber.unsubscribed'
  ]
] as const;
const senderId = z.string().regex(/^[A-Za-z0-9_-]+$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const baseTargetSchema = z.object({ topic: topicSchema, credential: digest });
const targetSchema = baseTargetSchema.extend({ signingRevision: digest });
const registrationSchema = baseTargetSchema.extend({
  signingRevision: digest.optional(), // Existing registrations remain cleanable after rotation.
  hookId: senderId,
  accountId: senderId,
  url: z.string().url(),
  nonce: digest,
  signingSecret: z.string().min(1),
  previousSigningSecret: senderPreviousSigningSecretSchema.optional()
});
const hookSchema = z.object({
  id: senderId,
  account_id: senderId,
  topic: z.string().min(1),
  url: z.string().url(),
  status: z.string()
});
const pageSchema = z.object({
  data: z.array(z.object({ id: senderId, account_id: senderId })),
  links: z.object({ next: z.string().nullable() }),
  meta: z.object({ current_page: z.number().int().positive() })
});
const subscriberSchema = z
  .object({
    id: senderId,
    email: z.string(),
    firstname: z.string().nullish(),
    lastname: z.string().nullish(),
    created: z.string().nullish(),
    status: z.object({ email: z.string(), temail: z.string().optional() }).optional(),
    unsubscribed_at: z.string().nullish()
  })
  .passthrough();
const eventSchema = z.object({
  topic: topicSchema,
  eventId: z.string(),
  subscriber: subscriberSchema
});
const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
// A keyed, domain-separated revision changes with either credential, without
// exposing the signing secret or a plain hash of it in the target identifier.
const signingRevisionFor = (token: string, secret: string) =>
  createHmac('sha256', token)
    .update('sender-webhook-signing-revision\0')
    .update(secret)
    .digest('hex');
const targetId = (target: z.infer<typeof targetSchema>) =>
  `${target.signingRevision}:${target.topic}`;
const nonceParam = 'sender_registration';
const parsePage = (value: unknown, page: number) => {
  let result = parseWithServiceError(pageSchema, value, 'Invalid Sender webhook list.');
  if (result.meta.current_page !== page)
    throw createApiServiceError('Sender returned a different webhook list page.');
  return result;
};

export let subscriberEvents = triggerGroup(spec, {
  key: 'subscribers',
  name: 'Subscriber Events',
  description: 'Receive subscriber changes from a Sender account on a paid plan.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw createApiServiceError('Sender subscriber topics are not paginated.');
        if (!ctx.auth.webhookSigningSecret)
          throw createApiServiceError(
            'Add the signing secret from Settings → Webhooks to the Sender connection.'
          );
        let client = new Client(ctx.auth);
        // The authorized list is a permission check; the targets are the
        // account's fixed subscriber topics, not the webhooks already created.
        parsePage(await client.listWebhooks(), 1);
        let credential = hash(ctx.auth.token);
        let signingRevision = signingRevisionFor(
          ctx.auth.token,
          ctx.auth.webhookSigningSecret
        );
        return {
          targets: topics.map(([topic, , name]) => {
            let target = { topic, credential, signingRevision };
            return {
              webhookTargetIdentifier: targetId(target),
              webhookTargetPayload: target,
              targetOwnership: 'single_user' as const,
              name,
              metadata: { topic }
            };
          }),
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        let target = parseWithServiceError(
          targetSchema,
          ctx.input.webhookTargetPayload,
          'Invalid Sender webhook target.'
        );
        if (!ctx.auth.webhookSigningSecret)
          throw createApiServiceError(
            'Add the signing secret from Settings → Webhooks to the Sender connection.'
          );
        if (
          targetId(target) !== ctx.input.webhookTargetIdentifier ||
          target.credential !== hash(ctx.auth.token) ||
          target.signingRevision !==
            signingRevisionFor(ctx.auth.token, ctx.auth.webhookSigningSecret)
        )
          throw createApiServiceError(
            'The Sender webhook target belongs to another connection or an older signing secret.'
          );
        let endpoint = z.url({ protocol: /^https$/ }).safeParse(ctx.input.webhookUrl);
        let url = endpoint.success ? new URL(endpoint.data) : null;
        if (!url || url.protocol !== 'https:' || url.username || url.password || url.hash)
          throw createApiServiceError('Sender requires a valid HTTPS webhook URL.');
        // Sender signs only the body, which does not include the topic. Use a
        // distinct private URL value for each hook; never trust a public topic query.
        let nonce = randomBytes(32).toString('hex');
        url.searchParams.set(nonceParam, nonce);
        let client = new Client(ctx.auth);
        let accountId = parsePage(await client.listWebhooks(), 1).data[0]?.account_id;
        let response = await client.createWebhook({ url: url.href, topic: target.topic });
        let result = hookSchema.safeParse(response);
        let hook = result.data;
        if (
          !hook ||
          hook.url !== url.href ||
          hook.topic !== target.topic ||
          hook.status !== 'ACTIVE' ||
          (accountId !== undefined && hook.account_id !== accountId)
        ) {
          let recoverable = z.object({ id: senderId }).safeParse(response);
          if (recoverable.success) await client.deleteWebhook(recoverable.data.id);
          throw createApiServiceError(
            'Sender did not confirm the requested webhook configuration.'
          );
        }
        let previous = ctx.auth.previousWebhookSigningSecret;
        return {
          webhookRegistrationIdentifier: hook.id,
          webhookRegistrationPayload: {
            ...target,
            hookId: hook.id,
            accountId: hook.account_id,
            url: hook.url,
            nonce,
            signingSecret: ctx.auth.webhookSigningSecret,
            ...(previous && previous.expiresAt > Date.now()
              ? { previousSigningSecret: previous }
              : {})
          }
        };
      },
      webhookUnregister: async ctx => {
        let saved = parseWithServiceError(
          registrationSchema,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Sender webhook.'
        );
        let client = new Client(ctx.auth);
        try {
          let hook = parseWithServiceError(
            hookSchema,
            await client.getWebhook(saved.hookId),
            'Invalid Sender webhook.'
          );
          if (
            hook.id !== saved.hookId ||
            hook.account_id !== saved.accountId ||
            hook.topic !== saved.topic ||
            hook.url !== saved.url
          )
            throw createApiServiceError(
              'The current Sender webhook does not match the saved registration.'
            );
          let result = await client.deleteWebhook(saved.hookId);
          if (!result.success)
            throw createApiServiceError('Sender did not confirm webhook deletion.');
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
          let accountConfirmed = false;
          for (let page = 1; page <= 10; page++) {
            let result = parsePage(await client.listWebhooks(page), page);
            for (let hook of result.data) {
              if (hook.account_id !== saved.accountId || hook.id === saved.hookId) throw error;
              accountConfirmed = true;
            }
            if (result.links.next === null) {
              if (accountConfirmed || saved.credential === hash(ctx.auth.token)) return;
              throw error;
            }
          }
          throw error;
        }
      }
    },
    process: async ctx => {
      let reject = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn(`sender_webhook_${reason}`);
        return skipWebhook(`sender_webhook_${reason}`, { status, headers, body: '' });
      };
      let saved = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      let request = ctx.input.request;
      if (request.method !== 'POST') return reject('method_invalid', 405, { Allow: 'POST' });
      let rejectSignature = () => {
        ctx.warn('sender_webhook_signature_invalid');
        // A skip (including legacy empty 4xx responses) is acknowledged as 200.
        // Sender must retry on signing-key mismatch, including during rotation.
        return { events: [], response: { status: 503, body: '' } };
      };
      let signature = request.headers.get('X-Sender-Hmac-Sha256');
      if (!signature || !digest.safeParse(signature).success) return rejectSignature();
      let raw = new Uint8Array(await request.arrayBuffer());
      let verifies = (secret: string) =>
        verifyHmacSignature({
          secret,
          payload: raw,
          digest: 'hex',
          signature
        });
      let previous = saved.data.previousSigningSecret;
      if (
        !verifies(saved.data.signingSecret) &&
        !(previous && previous.expiresAt > Date.now() && verifies(previous.secret))
      )
        return rejectSignature();
      let [nonce, ...otherNonces] = new URL(request.url).searchParams.getAll(nonceParam);
      if (otherNonces.length || !timingSafeStringEqual(saved.data.nonce, nonce))
        return reject('identity_mismatch', 403);
      let payload: unknown;
      try {
        payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return reject('json_invalid', 400);
      }
      let parsed = subscriberSchema.safeParse(payload);
      if (!parsed.success) return reject('event_invalid', 400);
      let topic = saved.data.topic;
      // Sender has no delivery ID or signed timestamp. An exact payload replay
      // is deduplicated within the retention window; same-body updates coalesce.
      let eventId = `${topic}:${hash(raw)}`;
      return {
        events: [
          {
            payload: { topic, eventId, subscriber: parsed.data },
            idempotencyKey: eventId,
            matchers: []
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  // Automatic registrations route by subscription; the secret URL binds the topic.
  .routingMatchers(async () => [])
  .build();

export let subscriberTriggers = topics.map(([topic, key, name, type]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(subscriberEvents)
    .input(eventSchema)
    .output(
      z.object({
        subscriberId: z.string(),
        email: z.string(),
        emailStatus: z.string().nullable(),
        subscriber: subscriberSchema
      })
    )
    .eventAttributes(['subscriberId', 'emailStatus'])
    .matches(payload => {
      let result = eventSchema.safeParse(payload);
      return result.success && result.data.topic === topic;
    })
    .map(async ({ input: { eventId, subscriber } }) => ({
      type,
      id: eventId,
      output: {
        subscriberId: subscriber.id,
        email: subscriber.email,
        emailStatus: subscriber.status?.email ?? null,
        subscriber
      }
    }))
    .build()
);
