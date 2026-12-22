import {
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { squarespaceServiceError } from '../lib/errors';
import { spec } from '../spec';

const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const target = z.object({ websiteId: id });
const website = z.object({ id, title: z.string().optional() });
const identity = target.extend({ clientId: id, id });
const subscription = identity.extend({
  endpointUrl: z.string(),
  topics: z.array(z.string())
});
const registration = identity.extend({ secret: z.string().regex(/^(?:[a-f0-9]{2})+$/i) });
const listing = z.object({ webhookSubscriptions: z.array(identity).max(25) });
const topics = ['order.create', 'order.update'] as const;
// Squarespace's order.create example omits seconds: 2020-04-22T22:18+00:00.
const notificationTime = z.union([
  z.iso.datetime({ offset: true, precision: -1 }),
  z.iso.datetime({ offset: true })
]);
const envelope = identity.omit({ clientId: true }).extend({
  subscriptionId: id,
  topic: z.string().min(1),
  createdOn: notificationTime,
  data: z.record(z.string(), z.unknown())
});
const created = envelope.extend({
  topic: z.literal('order.create'),
  data: z.object({ orderId: id })
});
const updated = envelope.extend({
  topic: z.literal('order.update'),
  data: z.object({ orderId: id, update: z.string().min(1) })
});
const orderEvent = z.discriminatedUnion('topic', [created, updated]);
const targetKey = (websiteId: string, clientId: string) =>
  JSON.stringify([websiteId, clientId]);
const eventKey = (event: z.infer<typeof envelope>) => `${event.websiteId}:${event.id}`;
const upstreamList = async (client: Client) =>
  parseWithServiceError(
    listing,
    await client.listWebhookSubscriptions(),
    'Invalid Squarespace subscription list.'
  ).webhookSubscriptions;

const confirmWebsite = async (client: Client, websiteId: string) => {
  const current = parseWithServiceError(
    website,
    await client.getSiteInfo(),
    'Invalid Squarespace website.'
  );
  if (current.id !== websiteId)
    throw squarespaceServiceError('The Squarespace website does not match.');
};

const httpsUrl = z.url({ protocol: /^https$/ }).refine(value => {
  const url = new URL(value);
  return !url.username && !url.password && !url.hash;
});

export const commerceOrders = triggerGroup(spec, {
  key: 'commerce_orders',
  name: 'Commerce Orders',
  description: 'Receive notifications when Squarespace creates or updates an order.',
  eventSchema: orderEvent
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw squarespaceServiceError('Invalid Squarespace page token.');
        const clientId = id.safeParse(ctx.auth.webhookClientId);
        if (!clientId.success) return { targets: [], nextPageToken: null };
        const client = new Client(ctx.auth);
        try {
          const site = parseWithServiceError(
            website,
            await client.getSiteInfo(),
            'Invalid Squarespace website.'
          );
          await upstreamList(client);
          return {
            targets: [
              {
                webhookTargetIdentifier: targetKey(site.id, clientId.data),
                webhookTargetPayload: { websiteId: site.id },
                name: site.title || site.id,
                metadata: { websiteId: site.id },
                targetOwnership: 'multi_user'
              }
            ],
            nextPageToken: null
          };
        } catch (error) {
          if ([403, 404].includes(getUpstreamErrorStatus(error) ?? 0)) {
            return { targets: [], nextPageToken: null };
          }
          throw error;
        }
      },
      webhookRegister: async ctx => {
        const clientId = parseWithServiceError(
          id,
          ctx.auth.webhookClientId,
          'Squarespace order events require OAuth.'
        );
        const { websiteId } = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Squarespace website target.'
        );
        const endpointUrl = parseWithServiceError(
          httpsUrl,
          ctx.input.webhookUrl,
          'Squarespace requires an HTTPS callback URL.'
        );
        if (ctx.input.webhookTargetIdentifier !== targetKey(websiteId, clientId)) {
          throw squarespaceServiceError('The Squarespace website target does not match.');
        }
        const client = new Client(ctx.auth);
        await confirmWebsite(client, websiteId);
        const response = await client.createWebhookSubscription({
          endpointUrl,
          topics: [...topics]
        });
        const saved = registration.safeParse(response);
        const hook = subscription.safeParse(response);
        if (
          !saved.success ||
          !hook.success ||
          hook.data.websiteId !== websiteId ||
          hook.data.clientId !== clientId ||
          hook.data.endpointUrl !== endpointUrl ||
          hook.data.topics.length !== topics.length ||
          !topics.every(topic => hook.data.topics.includes(topic))
        ) {
          const createdId = z.object({ id }).safeParse(response);
          if (createdId.success) await client.deleteWebhookSubscription(createdId.data.id);
          throw squarespaceServiceError(
            'Squarespace did not confirm the requested webhook configuration.'
          );
        }
        return {
          webhookRegistrationIdentifier: saved.data.id,
          webhookRegistrationPayload: saved.data
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid Squarespace registration.'
        );
        if (
          ctx.auth.webhookClientId !== saved.clientId ||
          (ctx.input.webhookRegistrationIdentifier &&
            ctx.input.webhookRegistrationIdentifier !== saved.id)
        ) {
          throw squarespaceServiceError(
            'The Squarespace registration does not match this OAuth client.'
          );
        }
        const client = new Client(ctx.auth);
        await confirmWebsite(client, saved.websiteId);
        const isPresent = async () => {
          const entries = await upstreamList(client);
          const found = entries.find(entry => entry.id === saved.id);
          if (found) {
            if (found.websiteId === saved.websiteId && found.clientId === saved.clientId)
              return true;
            throw squarespaceServiceError(
              'Squarespace returned a subscription for a different website or OAuth client.'
            );
          }
          if (entries.length === 25)
            throw squarespaceServiceError(
              'The Squarespace subscription list may be incomplete.'
            );
          return false;
        };
        if (!(await isPresent())) return;
        try {
          await client.deleteWebhookSubscription(saved.id);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404 || (await isPresent())) throw error;
        }
      }
    },
    // https://developers.squarespace.com/commerce-apis/webhooks/verifying-notifications
    process: async ctx => {
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn({ message: 'Ignored Squarespace webhook', data: { reason } });
        return skipWebhook(`squarespace_webhook_${reason}`, { status, headers });
      };
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST') return skip('method_not_allowed', 405, { Allow: 'POST' });
      const signature = request.headers.get('squarespace-signature');
      if (!signature || !/^[a-f0-9]{64}$/i.test(signature))
        return skip('signature_invalid', 401);
      const body = new Uint8Array(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: Buffer.from(saved.data.secret, 'hex'),
          payload: body,
          signature: signature.toLowerCase(),
          digest: 'hex'
        })
      )
        return skip('signature_invalid', 401);
      let raw: unknown;
      try {
        raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
      } catch {
        return skip('body_invalid', 400);
      }
      const event = envelope.safeParse(raw);
      if (!event.success) return skip('envelope_invalid', 400);
      if (
        event.data.websiteId !== saved.data.websiteId ||
        event.data.subscriptionId !== saved.data.id
      ) {
        return skip('identity_mismatch', 403);
      }
      const age = Date.now() - Date.parse(event.data.createdOn);
      // Squarespace retries for 48 hours; allow clock skew without dropping late valid retries.
      if (age < -300_000 || age > 48 * 3_600_000 + 300_000)
        return skip('timestamp_invalid', 401);
      if (!topics.some(topic => topic === event.data.topic))
        return skip('topic_unsupported', 200);
      const parsed = orderEvent.safeParse(raw);
      if (!parsed.success) return skip('order_invalid', 400);
      // Automatic webhook routing uses the verified registration's subscriptions.
      return {
        events: [
          { payload: parsed.data, matchers: [], idempotencyKey: eventKey(parsed.data) }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => [])
  .build();

const output = z.object({ websiteId: id, orderId: id, createdOn: z.string() });
const mapped = (event: z.infer<typeof orderEvent>) => ({
  websiteId: event.websiteId,
  orderId: event.data.orderId,
  createdOn: event.createdOn
});

export const orderCreated = SlateTrigger.create(spec, {
  key: 'order_created',
  name: 'Order Created'
})
  .triggerGroup(commerceOrders)
  .input(created)
  .output(output)
  .eventAttributes(['websiteId', 'orderId'])
  .matches(payload => created.safeParse(payload).success)
  .map(async ctx => ({
    type: ctx.input.topic,
    id: eventKey(ctx.input),
    output: mapped(ctx.input)
  }))
  .build();

export const orderUpdated = SlateTrigger.create(spec, {
  key: 'order_updated',
  name: 'Order Updated'
})
  .triggerGroup(commerceOrders)
  .input(updated)
  .output(output.extend({ update: z.string() }))
  .eventAttributes(['websiteId', 'orderId', 'update'])
  .matches(payload => updated.safeParse(payload).success)
  .map(async ctx => ({
    type: ctx.input.topic,
    id: eventKey(ctx.input),
    output: { ...mapped(ctx.input), update: ctx.input.data.update }
  }))
  .build();
