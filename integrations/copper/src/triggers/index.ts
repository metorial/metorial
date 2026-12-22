import { randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const families = [
  { object: 'lead', key: 'lead_changed', name: 'Lead Changed' },
  { object: 'person', key: 'person_changed', name: 'Person Changed' },
  { object: 'opportunity', key: 'opportunity_changed', name: 'Opportunity Changed' }
] as const;
const types = ['lead', 'person', 'opportunity'] as const;
const actions = ['new', 'update', 'delete'] as const;
const actionNames = { new: 'created', update: 'updated', delete: 'deleted' } as const;
const secretHeader = 'X-Copper-Webhook-Secret';
const id = z.number().int().positive();
const target = z.object({ accountId: id, type: z.enum(types), event: z.enum(actions) });
const registration = target.extend({ hookId: id, secret: z.string().regex(/^[a-f0-9]{64}$/) });
const subscription = z.object({
  id,
  target: z.string(),
  type: z.string(),
  event: z.string(),
  headers: z.record(z.string(), z.string())
});
const fields = z.record(z.string(), z.unknown());
const notification = z.object({
  subscription_id: id,
  type: z.string().min(1),
  event: z.string().min(1),
  ids: z.array(id).min(1).max(30),
  timestamp: z.iso.datetime({ offset: true }),
  updated_attributes: fields.optional()
});
const eventSchema = z.object({
  subscriptionId: id,
  type: z.enum(types),
  event: z.enum(actions),
  recordId: id,
  timestamp: notification.shape.timestamp,
  updatedAttributes: fields.optional()
});
const targetId = (value: z.infer<typeof target>) =>
  `${value.accountId}:${value.type}:${value.event}`;
const eventId = (value: z.infer<typeof eventSchema>) =>
  `${value.subscriptionId}:${value.timestamp}:${value.recordId}`;

export const crmEvents = triggerGroup(spec, {
  key: 'crm_events',
  name: 'CRM Events',
  description: 'Watch changes to Copper leads, people and opportunities.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw createApiServiceError('Invalid Copper target page token.');
        try {
          const client = new Client(ctx.auth);
          const account = await client.getAccount();
          await client.listWebhooks();
          return {
            targets: families.flatMap(({ object, name }) =>
              actions.map(event => {
                const payload = { accountId: account.id, type: object, event };
                return {
                  webhookTargetIdentifier: targetId(payload),
                  webhookTargetPayload: payload,
                  targetOwnership: 'single_user' as const,
                  name: `${name.replace(' Changed', '')} ${actionNames[event]}`,
                  metadata: payload
                };
              })
            ),
            nextPageToken: null
          };
        } catch (error) {
          const status = getUpstreamErrorStatus(error);
          if (status === 403 || status === 404) return { targets: [], nextPageToken: null };
          throw error;
        }
      },
      webhookRegister: async ctx => {
        const selected = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Copper webhook target.'
        );
        const url = z.url({ protocol: /^https$/ }).safeParse(ctx.input.webhookUrl);
        if (!url.success || new URL(url.data).username || new URL(url.data).password)
          throw createApiServiceError(
            'Copper webhooks require an HTTPS URL without embedded credentials.'
          );
        const client = new Client(ctx.auth);
        if (
          selected.accountId !== (await client.getAccount()).id ||
          targetId(selected) !== ctx.input.webhookTargetIdentifier
        )
          throw createApiServiceError(
            'The Copper webhook target no longer matches the connected account.'
          );
        const secret = randomBytes(32).toString('hex');
        const response = await client.createWebhook({
          target: ctx.input.webhookUrl,
          type: selected.type,
          event: selected.event,
          headers: { [secretHeader]: secret }
        });
        const recoverable = z.object({ id }).safeParse(response);
        const created = subscription.safeParse(response);
        if (
          !created.success ||
          created.data.target !== ctx.input.webhookUrl ||
          created.data.type !== selected.type ||
          created.data.event !== selected.event ||
          !Object.entries(created.data.headers).some(
            ([key, value]) =>
              key.toLowerCase() === secretHeader.toLowerCase() &&
              timingSafeStringEqual(secret, value)
          )
        ) {
          if (recoverable.success) await client.deleteWebhook(recoverable.data.id);
          throw createApiServiceError(
            'Copper did not confirm the requested webhook configuration.'
          );
        }
        return {
          webhookRegistrationIdentifier: String(created.data.id),
          webhookRegistrationPayload: { ...selected, hookId: created.data.id, secret }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Copper webhook.'
        );
        const client = new Client(ctx.auth);
        if ((await client.getAccount()).id !== saved.accountId)
          throw createApiServiceError('The Copper webhook belongs to a different account.');
        try {
          await client.deleteWebhook(saved.hookId);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
          const listing = z.array(z.object({ id })).safeParse(await client.listWebhooks());
          if (!listing.success || listing.data.some(item => item.id === saved.hookId))
            throw error;
        }
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (reason: string, status: number) => {
        const code = `copper_webhook_${reason}`;
        ctx.warn({ reason: code });
        return skipWebhook(code, {
          status,
          body: '',
          headers: status === 405 ? { Allow: 'POST' } : undefined
        });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST') return reject('method_invalid', 405);
      // Copper forwards a static subscriber-supplied header, not a body signature.
      if (!timingSafeStringEqual(saved.data.secret, request.headers.get(secretHeader)))
        return reject('secret_invalid', 401);
      let body: unknown;
      try {
        body = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return reject('body_invalid', 400);
      }
      const parsed = notification.safeParse(body);
      if (!parsed.success) return reject('envelope_invalid', 400);
      const event = parsed.data;
      if (
        event.subscription_id !== saved.data.hookId ||
        event.type !== saved.data.type ||
        event.event !== saved.data.event
      )
        return reject('identity_mismatch', 403);
      return {
        events: [...new Set(event.ids)].map(recordId => {
          const payload = {
            recordId,
            subscriptionId: saved.data.hookId,
            type: saved.data.type,
            event: saved.data.event,
            timestamp: event.timestamp,
            updatedAttributes: event.updated_attributes
          };
          return { payload, matchers: [], idempotencyKey: eventId(payload) };
        }),
        response: { status: 200, body: '' }
      };
    }
  })
  // Automatic webhooks route by the target subscription.
  .routingMatchers(async () => [])
  .build();

export const crmTriggers = families.map(({ object, key, name }) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(crmEvents)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['recordId', 'event'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return event.success && event.data.type === object;
    })
    .map(async ({ input }) => ({
      id: eventId(input),
      type: `${object}.${actionNames[input.event]}`,
      output: input
    }))
    .build()
);
