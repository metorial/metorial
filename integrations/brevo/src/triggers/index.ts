import { randomBytes } from 'node:crypto';
import { ServiceError } from '@lowerdeck/error';
import {
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { brevoServiceError } from '../lib/errors';
import { spec } from '../spec';

const events = ['delivered', 'hardBounce'];
const secretHeader = 'x-brevo-callback-token';
const hookId = z.number().int().positive();
const accountId = z.string().min(1);
const target = z.object({ accountId });
const registration = target.extend({
  hookId,
  secret: z.string().regex(/^[a-f0-9]{64}$/)
});
const output = z.object({
  accountId,
  messageId: z.string().min(1),
  recipient: z.string().min(1).optional(),
  event: z.enum(['delivered', 'hard_bounce']),
  occurredAt: z.iso.datetime(),
  reason: z.string().optional()
});
const eventSchema = output.extend({ id: z.string().min(1) });
const listedHooks = z.object({ webhooks: z.array(z.object({ id: hookId })) });
const hookConfig = z.object({
  id: hookId,
  type: z.literal('transactional'),
  channel: z.literal('email').optional(),
  url: z.string(),
  batched: z.literal(false).optional(),
  events: z.array(z.string()),
  headers: z.array(z.object({ key: z.string(), value: z.string() }))
});
const envelope = z.object({ event: z.string(), id: hookId.optional() });
const delivery = z.object({
  'message-id': z.string().min(1),
  email: output.shape.recipient,
  ts_event: z.number().int().nonnegative().max(8_640_000_000_000),
  reason: z.string().optional()
});
const urlSchema = z.url({ protocol: /^https$/ }).refine(value => {
  const url = new URL(value);
  return !url.username && !url.password && !url.hash;
});

const resolveAccount = async (client: Client) => {
  const value = parseWithServiceError(
    z.object({ organization_id: accountId, companyName: z.string().optional() }),
    await client.getAccount(),
    'Brevo did not return an organization ID.'
  );
  return { accountId: value.organization_id, name: value.companyName || 'Brevo account' };
};
const listHooks = async (client: Client) =>
  parseWithServiceError(
    listedHooks,
    await client.getWebhooks('transactional').catch(error => {
      // Without any webhook, Brevo answers with this error instead of an empty list.
      if (error instanceof ServiceError && error.data.upstreamCode === 'document_not_found')
        return { webhooks: [] };
      throw error;
    }),
    'Brevo did not return a valid transactional webhook list.'
  ).webhooks;
const removeHook = async (client: Client, id: number) => {
  try {
    await client.deleteWebhook(id);
  } catch (error) {
    if (
      getUpstreamErrorStatus(error) !== 404 ||
      (await listHooks(client)).some(h => h.id === id)
    ) {
      throw error;
    }
  }
};

export const transactionalEvents = triggerGroup(spec, {
  key: 'transactional_events',
  name: 'Brevo Transactional Email Events',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken != null) {
          throw brevoServiceError('Brevo organization discovery does not support pagination.');
        }
        try {
          const client = new Client(ctx.auth);
          const { accountId, name } = await resolveAccount(client);
          await listHooks(client);
          return {
            targets: [
              {
                webhookTargetIdentifier: accountId,
                webhookTargetPayload: { accountId },
                metadata: { accountId },
                name,
                targetOwnership: 'multi_user'
              }
            ],
            nextPageToken: null
          };
        } catch (error) {
          if (![403, 404].includes(getUpstreamErrorStatus(error) ?? 0)) throw error;
          return { targets: [], nextPageToken: null };
        }
      },
      webhookRegister: async ctx => {
        const client = new Client(ctx.auth);
        const selected = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Brevo target.'
        );
        const { accountId } = await resolveAccount(client);
        if (
          selected.accountId !== accountId ||
          ctx.input.webhookTargetIdentifier !== accountId
        ) {
          throw brevoServiceError(
            'The Brevo credentials do not match the selected organization.'
          );
        }
        const url = parseWithServiceError(
          urlSchema,
          ctx.input.webhookUrl,
          'Brevo events require an HTTPS callback URL.'
        );
        const secret = randomBytes(32).toString('hex');
        const { webhookId } = await client.createWebhook({
          url,
          type: 'transactional',
          channel: 'email',
          events,
          batched: false,
          headers: [{ key: secretHeader, value: secret }]
        });
        const id = parseWithServiceError(
          hookId,
          webhookId,
          'Brevo did not return a webhook ID.'
        );
        try {
          const hook = parseWithServiceError(
            hookConfig,
            await client.getWebhook(id),
            'Invalid Brevo webhook configuration.'
          );
          if (
            hook.id !== id ||
            hook.url !== url ||
            hook.events.length !== events.length ||
            !events.every(event => hook.events.includes(event)) ||
            !hook.headers.some(
              header =>
                header.key.toLowerCase() === secretHeader &&
                timingSafeStringEqual(secret, header.value)
            )
          )
            throw brevoServiceError(
              'Brevo did not confirm the requested webhook configuration.'
            );
        } catch (error) {
          await removeHook(client, id);
          throw error;
        }
        return {
          webhookRegistrationIdentifier: String(id),
          webhookRegistrationPayload: { accountId, hookId: id, secret }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Brevo webhook.'
        );
        const client = new Client(ctx.auth);
        if ((await resolveAccount(client)).accountId !== saved.accountId) {
          throw brevoServiceError(
            'The Brevo credentials do not match the webhook organization.'
          );
        }
        await removeHook(client, saved.hookId);
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `brevo_webhook_${reason}`;
        if (status === 200) ctx.info(code);
        else ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST') return reject('method_invalid', 405, { Allow: 'POST' });
      // Brevo authenticates with static headers, not a signed body or timestamp.
      if (!timingSafeStringEqual(saved.data.secret, request.headers.get(secretHeader))) {
        return reject('authorization_invalid', 401);
      }
      let raw: unknown;
      try {
        raw = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return reject('json_invalid', 400);
      }
      const header = envelope.safeParse(raw);
      if (!header.success) return reject('envelope_invalid', 400);
      // Brevo's hard-bounce example omits the hook ID. In that case the
      // verified per-hook secret binds the delivery to the saved registration.
      if (header.data.id === undefined) {
        if (header.data.event !== 'hard_bounce') return reject('envelope_invalid', 400);
      } else if (header.data.id !== saved.data.hookId) {
        return reject('target_mismatch', 403);
      }
      const event = output.shape.event.safeParse(header.data.event);
      if (!event.success) return reject('event_unsupported', 200);
      const details = delivery.safeParse(raw);
      if (!details.success) return reject('event_invalid', 400);
      const { 'message-id': messageId, email: recipient, ts_event, reason } = details.data;
      if (event.data === 'delivered' && recipient === undefined) {
        return reject('event_invalid', 400);
      }
      // The documented retry schedule spans 11h10m. Allow queueing and clock skew.
      const age = Date.now() - ts_event * 1000;
      if (age > 86_400_000 || age < -300_000) {
        return reject('timestamp_outside_window', 401);
      }
      const { accountId } = saved.data;
      const id = JSON.stringify([accountId, messageId, recipient, event.data, ts_event]);
      return {
        response: { status: 200, body: '' },
        events: [
          {
            payload: {
              id,
              accountId,
              messageId,
              ...(recipient === undefined ? {} : { recipient }),
              event: event.data,
              occurredAt: new Date(ts_event * 1000).toISOString(),
              reason
            },
            // Automatic groups route to the verified registration's subscriptions.
            matchers: [],
            idempotencyKey: id
          }
        ]
      };
    }
  })
  .routingMatchers(async () => [])
  .build();

export const transactionalTriggers = [
  { event: 'delivered', key: 'email_delivered', name: 'Transactional Email Delivered' },
  { event: 'hard_bounce', key: 'email_hard_bounced', name: 'Transactional Email Hard Bounced' }
].map(({ event, key, name }) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(transactionalEvents)
    .input(eventSchema)
    .output(event === 'delivered' ? output.required({ recipient: true }) : output)
    .eventAttributes(['accountId', 'messageId'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return (
        parsed.success &&
        parsed.data.event === event &&
        (event !== 'delivered' || parsed.data.recipient !== undefined)
      );
    })
    .map(async ({ input: { id, ...output } }) => ({ type: `email.${event}`, id, output }))
    .build()
);
