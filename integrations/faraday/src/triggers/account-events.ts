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
import { FaradayClient } from '../lib/client';
import { spec } from '../spec';

const families = {
  'resource.errored': ['resource_errored', 'Resource Errored'],
  'resource.ready_with_update': ['resource_ready_with_update', 'Resource Ready With Update'],
  'dataset.pixel_visitor_identified': ['pixel_visitor_identified', 'Pixel Visitor Identified']
} as const;
type EventType = keyof typeof families;
const eventTypes = Object.keys(families) as EventType[];
const uuid = z.string().uuid();
const dateTime = z.string().datetime({ offset: true });
const secretSchema = z
  .string()
  .regex(/^whsec_[A-Za-z0-9+/]+={0,2}$/)
  .refine(value => Buffer.from(value.slice(6), 'base64').length > 0);
const target = z.object({ accountId: uuid });
const registration = target.extend({ hookId: uuid, secret: secretSchema });
const account = z.object({ id: uuid, name: z.string() });
const hookIdentity = z.object({
  id: uuid,
  url: z.string(),
  enabled_events: z.array(z.string())
});
const createdHook = hookIdentity.extend({
  status: z.literal('enabled'),
  secret: secretSchema
});
const visitor = z.object({ event_id: z.string().min(1), timestamp: dateTime }).passthrough();
const sourceData = z.object({
  account_id: uuid,
  resource_id: uuid,
  resource_type: z.string().min(1),
  resource_name: z.string().optional(),
  visitor: visitor.optional()
});
const sourceEvent = z.object({ type: z.string(), timestamp: dateTime, data: sourceData });
const eventSchema = sourceEvent.extend({ messageId: z.string().min(1) });
const targetId = (accountId: string) => `account:${accountId}`;
const hasEvents = (events: string[]) =>
  events.length === eventTypes.length && eventTypes.every(type => events.includes(type));
const readAccount = async (client: FaradayClient) =>
  parseWithServiceError(
    account,
    await client.getCurrentAccount(),
    'Faraday returned an invalid account.'
  );
const listHooks = async (client: FaradayClient) =>
  parseWithServiceError(
    z.array(hookIdentity),
    await client.listWebhookEndpoints(),
    'Faraday returned an invalid webhook list.'
  );

const removeHook = async (client: FaradayClient, hookId: string) => {
  try {
    await client.deleteWebhookEndpoint(hookId);
  } catch (error) {
    if (
      getUpstreamErrorStatus(error) !== 404 ||
      (await listHooks(client)).some(hook => hook.id === hookId)
    ) {
      throw error;
    }
  }
};

export const accountEvents = triggerGroup(spec, {
  key: 'account_events',
  name: 'Account Events',
  description: 'Watch Faraday resources and Pixel visitor identifications.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw createApiServiceError('Faraday account discovery does not paginate.');
        const client = new FaradayClient(ctx.auth);
        const current = await readAccount(client);
        return {
          targets: [
            {
              webhookTargetIdentifier: targetId(current.id),
              webhookTargetPayload: { accountId: current.id },
              metadata: { accountId: current.id },
              name: current.name,
              targetOwnership: 'multi_user'
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const saved = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Faraday account target.'
        );
        const client = new FaradayClient(ctx.auth);
        const current = await readAccount(client);
        if (
          current.id !== saved.accountId ||
          targetId(current.id) !== ctx.input.webhookTargetIdentifier
        ) {
          throw createApiServiceError(
            'The Faraday connection does not match the selected account.'
          );
        }
        const url = ctx.input.webhookUrl;
        if (!z.string().url().safeParse(url).success || !url.startsWith('https://')) {
          throw createApiServiceError('Use an HTTPS URL for Faraday webhooks.');
        }
        const before = new Set((await listHooks(client)).map(hook => hook.id));
        let response: unknown;
        try {
          response = await client.createWebhookEndpoint({ url, enabled_events: eventTypes });
          const created = parseWithServiceError(
            createdHook,
            response,
            'Faraday returned an invalid webhook.'
          );
          if (
            before.has(created.id) ||
            created.url !== url ||
            !hasEvents(created.enabled_events)
          ) {
            throw createApiServiceError(
              'Faraday returned a webhook with unexpected settings.'
            );
          }
          return {
            webhookRegistrationIdentifier: created.id,
            webhookRegistrationPayload: {
              ...saved,
              hookId: created.id,
              secret: created.secret
            }
          };
        } catch (error) {
          const returned = z.object({ id: uuid }).safeParse(response);
          if (returned.success && !before.has(returned.data.id)) {
            await removeHook(client, returned.data.id);
          } else {
            const matches = (await listHooks(client)).filter(
              hook =>
                !before.has(hook.id) && hook.url === url && hasEvents(hook.enabled_events)
            );
            if (matches.length === 1) await removeHook(client, matches[0]!.id);
            if (matches.length > 1) ctx.warn('faraday_webhook_rollback_ambiguous');
          }
          throw error;
        }
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid Faraday webhook registration.'
        );
        const client = new FaradayClient(ctx.auth);
        if ((await readAccount(client)).id !== saved.accountId) {
          throw createApiServiceError(
            'The Faraday connection does not match the webhook account.'
          );
        }
        await removeHook(client, saved.hookId);
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `faraday_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST') return reject('method_invalid', 405, { Allow: 'POST' });
      const raw = Buffer.from(await request.arrayBuffer());
      // Standard Webhooks senders use either header prefix with the same signature scheme.
      const header = (name: string) =>
        request.headers.get(`svix-${name}`) ?? request.headers.get(`webhook-${name}`);
      const messageId = header('id');
      const timestamp = header('timestamp');
      const signatures = header('signature');
      if (
        !messageId ||
        !/^[\w-]{1,256}$/.test(messageId) ||
        !timestamp ||
        !/^\d{1,12}$/.test(timestamp) ||
        !signatures
      ) {
        return reject('signature_missing_or_malformed', 401);
      }
      if (Math.abs(Date.now() - Number(timestamp) * 1000) > 300_000) {
        return reject('timestamp_outside_tolerance', 401);
      }
      const signed = Buffer.concat([Buffer.from(`${messageId}.${timestamp}.`), raw]);
      const secret = Buffer.from(saved.data.secret.slice(6), 'base64');
      if (
        !signatures.split(/\s+/).some(
          signature =>
            /^v1,[A-Za-z0-9+/]{43}=$/.test(signature) &&
            verifyHmacSignature({
              secret,
              payload: signed,
              digest: 'base64',
              signature,
              prefix: 'v1,'
            })
        )
      )
        return reject('signature_invalid', 401);
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return reject('json_invalid', 400);
      }
      const envelope = z
        .object({ type: z.string(), data: z.object({ account_id: uuid }) })
        .safeParse(body);
      if (!envelope.success) return reject('envelope_invalid', 400);
      if (envelope.data.data.account_id !== saved.data.accountId)
        return reject('account_mismatch', 403);
      if (!eventTypes.includes(envelope.data.type as EventType))
        return reject('event_unsupported', 200);
      const event = sourceEvent.safeParse(body);
      if (
        !event.success ||
        (event.data.type === 'dataset.pixel_visitor_identified' && !event.data.data.visitor)
      ) {
        return reject('payload_invalid', 400);
      }
      return {
        // Automatic webhooks route by target subscription.
        events: [
          { payload: { ...event.data, messageId }, matchers: [], idempotencyKey: messageId }
        ],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async () => []) // Automatic webhooks route by target subscription.
  .build();

const output = z.object({
  accountId: uuid,
  resourceId: uuid,
  resourceType: z.string(),
  resourceName: z.string().optional(),
  timestamp: dateTime,
  visitor: visitor.optional()
});
export const accountTriggers = eventTypes.map(type => {
  const [key, name] = families[type];
  return SlateTrigger.create(spec, { key, name })
    .triggerGroup(accountEvents)
    .input(eventSchema)
    .output(output)
    .eventAttributes(['accountId', 'resourceId', 'resourceType'])
    .matches(payload => {
      const result = eventSchema.safeParse(payload);
      return (
        result.success &&
        result.data.type === type &&
        (type !== 'dataset.pixel_visitor_identified' || !!result.data.data.visitor)
      );
    })
    .map(async ({ input }) => ({
      type,
      id: input.messageId,
      output: {
        accountId: input.data.account_id,
        resourceId: input.data.resource_id,
        resourceType: input.data.resource_type,
        resourceName: input.data.resource_name,
        timestamp: input.timestamp,
        visitor: input.data.visitor
      }
    }))
    .build();
});
