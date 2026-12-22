import { randomBytes } from 'node:crypto';
import {
  assertNewPageToken,
  createApiServiceError,
  getUpstreamErrorStatus,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import type { Client } from '../lib/client';
import { createClient } from '../lib/helpers';
import { spec } from '../spec';

export const ticketWebhookTopics = [
  'ticket-created',
  'ticket-updated',
  'ticket-self-unsnoozed',
  'ticket-assignment-updated',
  'ticket-status-updated',
  'ticket-handed-over'
] as const;
const topic = z.enum(ticketWebhookTopics);
const target = z.object({ account: z.string().min(1).max(100), topic });
const id = z.number().int().positive();
const header = 'authorization';
const bearer = (secret: string) => `Bearer ${secret}`;
const savedSchema = target.extend({
  integrationId: id,
  secret: z.string().regex(/^[0-9a-f]{64}$/)
});
const safeUrl = z.url({ protocol: /^https$/ }).refine(value => {
  const parsed = new URL(value);
  return !parsed.username && !parsed.password && !parsed.hash;
});
const rawTicketId = z
  .string()
  .regex(/^[1-9]\d*$/)
  .transform(Number)
  .pipe(id);
export const gorgiasDatetime = z.iso.datetime({ local: true, offset: true });
export const gorgiasTime = (value: string) =>
  Date.parse(/(?:Z|[+-]\d\d:\d\d)$/.test(value) ? value : `${value}Z`);
const webhookEvent = target.extend({
  ticketId: id,
  occurredAt: gorgiasDatetime
});
const identifier = (value: z.output<typeof target>) =>
  JSON.stringify([value.account, value.topic]);
const deliveryId = (value: z.output<typeof webhookEvent>) =>
  JSON.stringify([
    value.account,
    value.topic,
    value.ticketId,
    ...(value.topic === 'ticket-created' ? [] : [value.occurredAt])
  ]);
const integration = z.object({
  id,
  type: z.literal('http'),
  deactivated_datetime: z.null().optional(),
  deleted_datetime: z.null().optional(),
  http: z.object({
    url: z.string(),
    method: z.literal('POST'),
    headers: z.record(z.string(), z.string()).nullish(),
    request_content_type: z.literal('application/x-www-form-urlencoded'),
    response_content_type: z.literal('application/json'),
    triggers: z.record(z.string(), z.boolean()),
    form: z.record(z.string(), z.unknown())
  })
});
const list = z.object({
  data: z.array(z.object({ id })),
  meta: z.object({ next_cursor: z.string().min(1).nullable() })
});
export const resolveGorgiasAccount = async (client: Client) => {
  const parsed = z
    .object({ domain: target.shape.account })
    .safeParse(await client.getAccount());
  if (!parsed.success)
    throw createApiServiceError('Gorgias did not return the account domain.');
  return parsed.data.domain.toLowerCase();
};

const removeIntegration = async (client: Client, integrationId: number) => {
  try {
    await client.deleteIntegration(integrationId);
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;
    let cursor: string | undefined;
    const seen = new Set<string>();
    for (let page = 0; page < 10; page++) {
      const result = list.safeParse(
        await client.listIntegrations({ cursor, limit: 100, type: 'http' })
      );
      if (!result.success || result.data.data.some(item => item.id === integrationId))
        throw error;
      if (result.data.meta.next_cursor === null) return;
      assertNewPageToken(seen, result.data.meta.next_cursor, () => error);
      cursor = result.data.meta.next_cursor;
    }
    throw error;
  }
};

export const ticketWebhooks = triggerGroup(spec, {
  key: 'ticket_webhooks',
  name: 'Gorgias Ticket Notifications',
  description:
    'Ticket creation, updates, assignment, status, snooze expiry, and handover notifications.',
  eventSchema: webhookEvent
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken != null) {
          throw createApiServiceError('Gorgias ticket webhook targets do not use pagination.');
        }
        const client = createClient(ctx.config, ctx.auth);
        const account = await resolveGorgiasAccount(client);
        try {
          await client.listIntegrations({ limit: 1, type: 'http' });
        } catch (error) {
          if ([403, 404].includes(getUpstreamErrorStatus(error) ?? 0)) {
            return { targets: [], nextPageToken: null };
          }
          throw error;
        }
        return {
          targets: ticketWebhookTopics.map(topic => {
            const value = { account, topic };
            return {
              webhookTargetIdentifier: identifier(value),
              name: `${account}: ${topic}`,
              metadata: value,
              webhookTargetPayload: value,
              targetOwnership: 'multi_user' as const
            };
          }),
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const client = createClient(ctx.config, ctx.auth);
        const selected = target.safeParse(ctx.input.webhookTargetPayload);
        const url = safeUrl.safeParse(ctx.input.webhookUrl);
        if (
          !selected.success ||
          !url.success ||
          identifier(selected.data) !== ctx.input.webhookTargetIdentifier ||
          (await resolveGorgiasAccount(client)) !== selected.data.account
        ) {
          throw createApiServiceError(
            'Select a webhook target for the connected Gorgias account and use an HTTPS URL.'
          );
        }
        const value = selected.data;
        const secret = randomBytes(32).toString('hex');
        const form = {
          account: value.account,
          topic: value.topic,
          ticketId: '{{ticket.id}}',
          occurredAt:
            value.topic === 'ticket-created'
              ? '{{ticket.created_datetime}}'
              : '{{ticket.updated_datetime}}'
        };
        const raw = await client.createIntegration({
          name: `Ticket notifications: ${value.topic}`,
          type: 'http',
          http: {
            url: url.data,
            method: 'POST',
            headers: { Authorization: bearer(secret) },
            request_content_type: 'application/x-www-form-urlencoded',
            response_content_type: 'application/json',
            triggers: { [value.topic]: true },
            form
          }
        });
        const integrationId = id.safeParse(raw?.id);
        if (!integrationId.success) {
          throw createApiServiceError('Gorgias did not return an HTTP integration ID.');
        }
        try {
          const hook = integration.safeParse(await client.getIntegration(integrationId.data));
          // The API reference also shows underscores in responses and uses the
          // assignee spelling in some examples.
          const canonical = (key: string) =>
            key.replaceAll('_', '-').replace('-assignee-', '-assignment-');
          const enabled = hook.success
            ? Object.entries(hook.data.http.triggers)
                .filter(([, value]) => value)
                .map(([key]) => canonical(key))
            : [];
          // Gorgias accepts headers on create but does not promise to return them.
          const returnedAuth = hook.success
            ? Object.entries(hook.data.http.headers ?? {}).filter(
                ([key]) => key.toLowerCase() === header
              )
            : [];
          if (
            !hook.success ||
            hook.data.id !== integrationId.data ||
            hook.data.http.url !== url.data ||
            enabled.length !== 1 ||
            enabled[0] !== value.topic ||
            !Object.entries(form).every(
              ([key, value]) => hook.data.http.form[key] === value
            ) ||
            (returnedAuth.length > 0 &&
              (returnedAuth.length !== 1 ||
                !timingSafeStringEqual(bearer(secret), returnedAuth[0]?.[1])))
          ) {
            throw createApiServiceError(
              'Gorgias did not confirm the requested active HTTP integration.'
            );
          }
        } catch (error) {
          await removeIntegration(client, integrationId.data);
          throw error;
        }
        return {
          webhookRegistrationIdentifier: String(integrationId.data),
          webhookRegistrationPayload: { ...value, integrationId: integrationId.data, secret }
        };
      },
      webhookUnregister: async ctx => {
        const saved = savedSchema.safeParse(ctx.input.webhookRegistrationPayload);
        if (!saved.success)
          throw createApiServiceError('The saved Gorgias webhook is invalid.');
        const client = createClient(ctx.config, ctx.auth);
        if ((await resolveGorgiasAccount(client)) !== saved.data.account) {
          throw createApiServiceError(
            'The current Gorgias credentials belong to another account.'
          );
        }
        await removeIntegration(client, saved.data.integrationId);
      }
    },
    process: async ctx => {
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `gorgias_webhook_${reason}`;
        ctx.warn({ reason: code, message: 'Gorgias delivery ignored.' });
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = savedSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('invalid_registration', 500);
      const request = ctx.input.request;
      if (request.method !== 'POST') return reject('invalid_method', 405, { Allow: 'POST' });
      // The public HTTP integration guide documents static HTTPS header auth.
      // The per-hook token is never included in the templated callback body.
      const secret = /^Bearer ([0-9a-f]{64})$/.exec(request.headers.get(header) ?? '')?.[1];
      if (!timingSafeStringEqual(saved.data.secret, secret)) {
        return reject('invalid_token', 401);
      }
      if (
        request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !==
        'application/x-www-form-urlencoded'
      )
        return reject('invalid_content_type', 400);
      let params: URLSearchParams;
      try {
        params = new URLSearchParams(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return reject('invalid_form', 400);
      }
      for (const field of ['account', 'topic', 'ticketId', 'occurredAt']) {
        if (params.getAll(field).length !== 1) return reject('invalid_form', 400);
      }
      const incomingTopic = topic.safeParse(params.get('topic'));
      if (!incomingTopic.success) return reject('unsupported_event', 200);
      const account = params.get('account')?.toLowerCase();
      if (account !== saved.data.account || incomingTopic.data !== saved.data.topic) {
        return reject('wrong_target', 403);
      }
      const ticketId = rawTicketId.safeParse(params.get('ticketId'));
      const event = webhookEvent.safeParse({
        account,
        topic: incomingTopic.data,
        ticketId: ticketId.data,
        occurredAt: params.get('occurredAt')
      });
      if (!event.success) return reject('invalid_form', 400);
      const age = Date.now() - gorgiasTime(event.data.occurredAt);
      if (!Number.isFinite(age)) return reject('invalid_form', 400);
      if (age > 86_400_000 || age < -300_000) return reject('stale_timestamp', 401);
      return {
        events: [
          { payload: event.data, matchers: [], idempotencyKey: deliveryId(event.data) }
        ],
        response: {
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: '{}'
        }
      };
    }
  })
  // Automatic subscriptions route using the verified account and topic target.
  .routingMatchers(async () => [])
  .build();

export const gorgiasTicketTriggers = ticketWebhookTopics.map(topic =>
  SlateTrigger.create(spec, {
    key: topic.replaceAll('-', '_'),
    name: topic
      .split('-')
      .map(word => `${word[0]?.toUpperCase()}${word.slice(1)}`)
      .join(' ')
  })
    .triggerGroup(ticketWebhooks)
    .input(webhookEvent)
    .output(webhookEvent)
    .eventAttributes(['account', 'topic', 'ticketId'])
    .matches(payload => webhookEvent.safeParse(payload).data?.topic === topic)
    .map(async ({ input }) => ({
      id: deliveryId(input),
      type: topic.replace('-', '.'),
      output: input
    }))
    .build()
);
