import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { AblyControlClient } from '../lib/control-client';
import { spec } from '../spec';

const sources = ['channel.message', 'channel.presence'] as const;
const presenceActions = ['absent', 'present', 'enter', 'leave', 'update'];

const eventSchema = z.object({
  source: z.enum(sources),
  appId: z.string(),
  channel: z.string(),
  messageId: z.string(),
  name: z.string().nullable(),
  action: z.string().nullable(),
  clientId: z.string().nullable(),
  connectionId: z.string().nullable(),
  timestamp: z.number().nullable(),
  encoding: z.string().nullable(),
  data: z.unknown()
});

const record = z.object({
  id: z.string().nullish(),
  name: z.string().nullish(),
  action: z.union([z.number(), z.string()]).nullish(),
  clientId: z.string().nullish(),
  connectionId: z.string().nullish(),
  timestamp: z.number().nullish(),
  encoding: z.string().nullish(),
  data: z.unknown()
});
const batch = z.object({
  items: z.array(
    z.object({
      source: z.string(),
      name: z.string().nullish(),
      timestamp: z.number().nullish(),
      data: z.record(z.string(), z.unknown())
    })
  )
});

const target = z.object({ appId: z.string().min(1) });
const registration = target.extend({
  keyId: z.string().min(1),
  signingSecret: z.string().min(1),
  ruleIds: z.array(z.string().min(1)).min(1)
});

const appSchema = z.object({
  id: z.string().min(1),
  name: z.string().nullish(),
  status: z.string().nullish()
});

const listApps = async (client: AblyControlClient) => {
  const me = parseWithServiceError(
    z.object({ account: z.object({ id: z.string().min(1) }) }),
    await client.getTokenDetails(),
    'Ably returned no account for this Control API token.'
  );
  return parseWithServiceError(
    z.array(appSchema),
    await client.listApps(me.account.id),
    'Ably returned an invalid app list.'
  );
};

const decode = (data: unknown, encoding: string | null) => {
  if (typeof data !== 'string' || encoding?.split('/').pop() !== 'json') {
    return { data: data ?? null, encoding };
  }
  try {
    const rest = encoding.split('/').slice(0, -1).join('/');
    return { data: JSON.parse(data) as unknown, encoding: rest || null };
  } catch {
    return { data, encoding };
  }
};

export const channelEvents = triggerGroup(spec, {
  key: 'channel_events',
  name: 'Channel Events',
  description: 'Messages published and presence changes on channels in an Ably app.',
  eventSchema
})
  // Automatic registrations route through target subscriptions, not connection matchers.
  .routingMatchers(async () => [])
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw createApiServiceError('Unexpected Ably app page token.');
        if (ctx.auth.authType !== 'control_token') {
          return { targets: [], nextPageToken: null, isPartial: true };
        }
        const apps = await listApps(new AblyControlClient(ctx.auth.token, ctx.auth.authType));
        return {
          targets: apps
            .filter(app => app.status !== 'disabled')
            .map(app => ({
              name: app.name ?? app.id,
              webhookTargetIdentifier: `ably:app:${app.id}`,
              webhookTargetPayload: { appId: app.id },
              metadata: { appId: app.id },
              targetOwnership: 'single_user' as const
            })),
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const { appId } = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Ably app target.'
        );
        if (ctx.input.webhookTargetIdentifier !== `ably:app:${appId}`)
          throw createApiServiceError('The Ably app target does not match its identifier.');
        if (!ctx.input.webhookUrl.startsWith('https://'))
          throw createApiServiceError('Use an HTTPS destination for Ably webhooks.');
        const client = new AblyControlClient(ctx.auth.token, ctx.auth.authType);
        if (!(await listApps(client)).some(app => app.id === appId))
          throw createApiServiceError('The Ably app is no longer available to this token.');

        // A dedicated key with no usable channel access serves only as the signing secret.
        const nonce = randomUUID();
        const key = parseWithServiceError(
          z.object({ id: z.string().min(1), key: z.string().regex(/^[^:]+:.+$/) }),
          await client.createKey(appId, {
            name: 'Webhook signing',
            capability: { [`webhook-signing-${nonce}`]: ['subscribe'] }
          }),
          'Ably did not return a signing key.'
        );
        const ruleIds: string[] = [];
        try {
          for (const source of sources) {
            const rule = parseWithServiceError(
              z.object({ id: z.string().min(1) }),
              await client.createRule(appId, {
                ruleType: 'http',
                requestMode: 'batch',
                source: { channelFilter: '', type: source },
                target: {
                  url: ctx.input.webhookUrl,
                  signingKeyId: key.id,
                  format: 'json',
                  enveloped: true
                }
              }),
              'Ably did not create the webhook rule.'
            );
            ruleIds.push(rule.id);
          }
        } catch (error) {
          // Best effort, so that a failed cleanup call does not skip the rest or hide the cause.
          await Promise.allSettled([
            ...ruleIds.map(ruleId => client.deleteRule(appId, ruleId)),
            client.revokeKey(appId, key.id)
          ]);
          throw error;
        }
        return {
          webhookRegistrationIdentifier: ruleIds.join(','),
          webhookRegistrationPayload: {
            appId,
            keyId: key.id,
            signingSecret: key.key.slice(key.key.indexOf(':') + 1),
            ruleIds
          }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Ably webhook registration.'
        );
        const client = new AblyControlClient(ctx.auth.token, ctx.auth.authType);
        let rules: { id: string }[];
        try {
          rules = await client.listRules(saved.appId);
        } catch (error) {
          if (
            getUpstreamErrorStatus(error) === 404 &&
            !(await listApps(client)).some(app => app.id === saved.appId)
          )
            return;
          throw error;
        }
        for (const ruleId of saved.ruleIds) {
          if (rules.some(rule => rule.id === ruleId)) {
            await client.deleteRule(saved.appId, ruleId);
          }
        }
        const keys = await client.listKeys(saved.appId);
        if (keys.some(key => key.id === saved.keyId && key.status !== 1)) {
          await client.revokeKey(saved.appId, saved.keyId);
        }
      }
    },
    process: async ctx => {
      const reject = (reason: string, status: number) =>
        skipWebhook(`ably_webhook_${reason}`, { status });
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      const request = ctx.input.request;
      if (request.method !== 'POST') return reject('method_invalid', 405);
      const raw = Buffer.from(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: saved.data.signingSecret,
          payload: raw,
          signature: request.headers.get('x-ably-signature') ?? '',
          digest: 'base64'
        })
      )
        return reject('signature_invalid', 401);
      let body: unknown;
      try {
        body = JSON.parse(raw.toString('utf8'));
      } catch {
        return reject('json_invalid', 400);
      }
      const parsed = batch.safeParse(body);
      if (!parsed.success) return reject('payload_invalid', 400);

      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      for (const item of parsed.data.items) {
        const source = sources.find(value => value === item.source);
        if (!source) continue;
        const list = source === 'channel.message' ? item.data.messages : item.data.presence;
        const channel = item.data.channelId;
        if (!Array.isArray(list) || typeof channel !== 'string') {
          ctx.warn('ably_webhook_item_skipped');
          continue;
        }
        list.forEach((entry, index) => {
          const message = record.safeParse(entry);
          if (!message.success) {
            ctx.warn('ably_webhook_message_skipped');
            return;
          }
          const value = message.data;
          const action =
            source === 'channel.presence' && value.action != null
              ? typeof value.action === 'number'
                ? (presenceActions[value.action] ?? String(value.action))
                : value.action
              : null;
          const messageId =
            value.id ?? seenEntryKey(JSON.stringify([channel, item.timestamp, index, entry]));
          events.push({
            idempotencyKey: `${saved.data.appId}:${source}:${channel}:${messageId}:${action ?? ''}`,
            payload: {
              source,
              appId: saved.data.appId,
              channel,
              messageId,
              name: value.name ?? null,
              action,
              clientId: value.clientId ?? null,
              connectionId: value.connectionId ?? null,
              timestamp: value.timestamp ?? item.timestamp ?? null,
              ...decode(value.data, value.encoding ?? null)
            }
          });
        });
      }
      return { events: events.map(event => ({ ...event, matchers: [] })) };
    }
  })
  .build();

const outputSchema = eventSchema.omit({ source: true });

const createChannelTrigger = (
  source: (typeof sources)[number],
  key: string,
  name: string,
  description: string,
  type: string
) =>
  SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(channelEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['appId', 'channel', 'name', 'clientId', 'action'])
    .matches(payload => (payload as { source?: unknown } | null)?.source === source)
    .map(async ({ input: { source: _source, ...output } }) => ({
      type,
      id: `${output.appId}:${output.channel}:${output.messageId}:${output.action ?? ''}`,
      output
    }))
    .build();

export const messagePublished = createChannelTrigger(
  'channel.message',
  'message_published',
  'Message Published',
  'A message was published to a channel.',
  'message.published'
);

export const presenceChanged = createChannelTrigger(
  'channel.presence',
  'presence_changed',
  'Presence Changed',
  'A member entered, updated, or left presence on a channel.',
  'presence.changed'
);
