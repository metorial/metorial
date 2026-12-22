import { randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const pageSize = 100;
const pageLimit = 10;
const text = z.string().min(1);
const objectId = z.string().regex(/^[a-fA-F0-9]{24}$/);
const secureUrl = z.url({ protocol: /^https$/ });
const secretSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const phone = z.string().regex(/^\+?[1-9]\d{5,14}$/);
const target = z.object({
  origin: secureUrl,
  channelId: objectId,
  page: z.number().int().min(1).max(pageLimit)
});
const registration = target.omit({ page: true }).extend({
  phoneNumber: phone.optional(),
  hookId: objectId,
  callbackUrl: secureUrl,
  secret: secretSchema
});
const channelList = z.object({
  channels: z
    .array(
      z.object({
        id: z.string().nullish(),
        name: z.string().nullish(),
        channel: z.string().nullish(),
        phone_number: z.string().nullish(),
        is_sandbox: z.boolean().nullish()
      })
    )
    .max(pageSize + 1)
});
const hook = z.object({
  id: objectId,
  url: text,
  channel_id: z.string().nullable(),
  channel_type: text,
  phone_number: z.string().nullish(),
  event_types: z.array(z.string()),
  status: text
});
const hookId = z.object({ id: objectId });
const inbound = z.looseObject({
  eventType: z.literal('message'),
  id: text,
  conversationId: text,
  whatsappMessageId: z.string().nullish(),
  channelType: z.string().nullish(),
  channelId: z.string().nullish(),
  channelPhoneNumber: phone.nullish(),
  created: z.string().datetime({ offset: true }),
  owner: z.literal(false),
  type: text,
  text: z.string().nullish()
});
const eventSchema = z.object({
  channelId: objectId,
  conversationId: text,
  messageId: text,
  messageType: text,
  createdAt: text,
  text: z.string().optional(),
  message: inbound
});
const idOf = (event: z.infer<typeof eventSchema>) => `${event.channelId}:${event.messageId}`;
const targetId = (value: Pick<z.infer<typeof target>, 'origin' | 'channelId'>) =>
  JSON.stringify([value.origin, value.channelId]);
const normalizedPhone = (value: string) => value.replace(/^\+/, '');

const supportedOrigin = (value: string) => {
  const parsed = secureUrl.safeParse(value);
  if (!parsed.success) return null;
  const url = new URL(parsed.data);
  if (url.username || url.password) return null;
  return ['https://live-mt-server.wati.io', 'https://eu-api.wati.io'].includes(url.origin)
    ? url.origin
    : null;
};
const withToken = (value: string, secret: string) => {
  const parsed = secureUrl.safeParse(value);
  if (!parsed.success) throw createApiServiceError('Use an HTTPS callback URL for Wati.');
  const url = new URL(parsed.data);
  if (url.username || url.password || url.hash || url.searchParams.has('token'))
    throw createApiServiceError(
      'The Wati callback URL cannot contain credentials, a fragment, or a token.'
    );
  url.searchParams.set('token', secret);
  return url.href;
};

const getChannels = async (client: Client, page: number) => {
  const parsed = channelList.safeParse(
    await client.listChannels({ pageNumber: page, pageSize })
  );
  if (!parsed.success) throw createApiServiceError('Wati returned an invalid channel list.');
  return parsed.data.channels;
};
const findChannel = (row: z.infer<typeof channelList>['channels'][number]) =>
  row.channel?.toLowerCase() === 'whatsapp' &&
  !row.is_sandbox &&
  objectId.safeParse(row.id).success;
const listHooks = async (client: Client, channelId?: string) => {
  const parsed = z
    .array(hook)
    .safeParse(
      channelId
        ? await client.listWebhookSubscriptions(channelId)
        : await client.listWebhookSubscriptions()
    );
  if (!parsed.success)
    throw createApiServiceError('Wati returned an invalid webhook subscription list.');
  return parsed.data;
};
const matchesHook = (row: z.infer<typeof hook>, channelId: string, url: string) =>
  row.channel_id === channelId &&
  row.channel_type.toLowerCase() === 'whatsapp' &&
  row.url === url;
const confirmHookAbsent = async (client: Client, id: string) => {
  // GET and DELETE can both return 404 for an inaccessible hook. The authorized unfiltered
  // listing also includes disconnected accounts and does not require the old channel to exist.
  if ((await listHooks(client)).some(row => row.id === id))
    throw createApiServiceError('Wati did not confirm removal of the webhook subscription.');
};
const removeHook = async (client: Client, id: string) => {
  try {
    const deleted = hookId.safeParse(await client.deleteWebhookSubscription(id));
    if (deleted.success && deleted.data.id === id) return;
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;
  }
  await confirmHookAbsent(client, id);
};

export const messageEvents = triggerGroup(spec, {
  key: 'message_events',
  name: 'WhatsApp Message Events',
  description: 'Receives new inbound messages for connected Wati WhatsApp numbers.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      async webhookTargetList(ctx) {
        const page = z
          .number()
          .int()
          .min(1)
          .max(pageLimit)
          .safeParse(ctx.input.pageToken ?? 1);
        if (!page.success) throw createApiServiceError('Invalid Wati channel discovery page.');
        const origin = supportedOrigin(ctx.config.apiEndpoint);
        if (!origin || !ctx.auth?.token) return { targets: [], nextPageToken: null };
        const client = new Client({ token: ctx.auth.token, apiEndpoint: origin });
        const rows = await getChannels(client, page.data);
        const targets = new Map<
          string,
          {
            webhookTargetIdentifier: string;
            webhookTargetPayload: z.infer<typeof target>;
            targetOwnership: 'multi_user';
            metadata: { channelId: string };
            name: string;
          }
        >();
        for (const row of rows) {
          if (!row.id || !findChannel(row)) continue;
          const value = {
            origin,
            channelId: row.id,
            page: page.data
          };
          const identifier = targetId(value);
          targets.set(identifier, {
            webhookTargetIdentifier: identifier,
            webhookTargetPayload: value,
            targetOwnership: 'multi_user',
            metadata: { channelId: value.channelId },
            name: row.name || row.phone_number || row.id
          });
        }
        const full = rows.length >= pageSize;
        const isPartial = full && page.data === pageLimit;
        if (isPartial) ctx.warn('wati_webhook_channel_discovery_page_limit');
        return {
          targets: [...targets.values()],
          nextPageToken: full && !isPartial ? page.data + 1 : null,
          isPartial
        };
      },
      async webhookRegister(ctx) {
        const value = target.safeParse(ctx.input.webhookTargetPayload);
        const origin = supportedOrigin(ctx.config.apiEndpoint);
        if (
          !origin ||
          !ctx.auth?.token ||
          !value.success ||
          value.data.origin !== origin ||
          targetId(value.data) !== ctx.input.webhookTargetIdentifier
        )
          throw createApiServiceError('The selected Wati webhook target is invalid.');
        const { channelId, page } = value.data;
        const client = new Client({ token: ctx.auth.token, apiEndpoint: origin });
        const row = (await getChannels(client, page)).find(
          row => row.id === channelId && findChannel(row)
        );
        if (!row)
          throw createApiServiceError(
            'Wati no longer lists this WhatsApp number on the selected page.'
          );

        const secret = randomBytes(32).toString('base64url');
        const callbackUrl = ctx.input.webhookUrl;
        const url = withToken(callbackUrl, secret);
        const channelPhone = phone.safeParse(row.phone_number).data;
        let id: string | undefined;
        try {
          const created = z
            .tuple([hookId])
            .safeParse(await client.createMessageWebhookSubscription(channelId, url));
          if (!created.success)
            throw createApiServiceError('Wati did not return the new subscription ID.');
          id = created.data[0].id;
          const read = hook.safeParse(await client.getWebhookSubscription(id));
          if (
            !read.success ||
            read.data.id !== id ||
            !matchesHook(read.data, channelId, url) ||
            read.data.status !== 'Enabled' ||
            read.data.event_types.length !== 1 ||
            read.data.event_types[0] !== 'message'
          )
            throw createApiServiceError('Wati did not confirm the requested message webhook.');
          const subscriptionPhone = phone.safeParse(read.data.phone_number).data;
          if (
            channelPhone &&
            subscriptionPhone &&
            normalizedPhone(channelPhone) !== normalizedPhone(subscriptionPhone)
          )
            throw createApiServiceError(
              'Wati returned a webhook for a different WhatsApp number.'
            );
          return {
            webhookRegistrationIdentifier: id,
            webhookRegistrationPayload: {
              origin,
              channelId,
              phoneNumber: subscriptionPhone ?? channelPhone,
              hookId: id,
              callbackUrl,
              secret
            }
          };
        } catch {
          try {
            if (id) {
              await removeHook(client, id);
            } else {
              for (const row of await listHooks(client, channelId)) {
                if (matchesHook(row, channelId, url)) await removeHook(client, row.id);
              }
            }
          } catch {
            throw createApiServiceError(
              'Wati webhook registration failed and removal could not be confirmed.'
            );
          }
          // Upstream errors may repeat the callback URL and its token; do not expose them.
          throw createApiServiceError(
            'Wati could not confirm the message webhook. Check the workspace permissions and webhook quota.'
          );
        }
      },
      async webhookUnregister(ctx) {
        const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
        const origin = supportedOrigin(ctx.config.apiEndpoint);
        if (!origin || !ctx.auth?.token || !saved.success || saved.data.origin !== origin)
          throw createApiServiceError(
            'The saved Wati webhook does not match this regional connection.'
          );
        const { channelId, hookId, callbackUrl, secret } = saved.data;
        const client = new Client({ token: ctx.auth.token, apiEndpoint: origin });
        const url = withToken(callbackUrl, secret);
        let row: z.infer<typeof hook>;
        try {
          const current = hook.safeParse(await client.getWebhookSubscription(hookId));
          if (!current.success)
            throw createApiServiceError('Wati returned an invalid webhook subscription.');
          row = current.data;
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
          await confirmHookAbsent(client, hookId);
          return;
        }
        const detached =
          row.channel_type.toLowerCase() === 'unknown' &&
          (row.channel_id === null || row.channel_id === channelId);
        if (
          row.id !== hookId ||
          row.url !== url ||
          (!detached && !matchesHook(row, channelId, url))
        )
          throw createApiServiceError(
            'The Wati subscription identity changed. It was not deleted.'
          );
        await removeHook(client, hookId);
      }
    },
    async process(ctx) {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `wati_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const tokens = new URL(request.url).searchParams.getAll('token');
      if (tokens.length !== 1 || !timingSafeStringEqual(saved.data.secret, tokens[0]))
        return skip('token_invalid', 401);
      let payload: unknown;
      try {
        payload = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return skip('json_invalid', 400);
      }
      const envelope = z.object({ eventType: text }).safeParse(payload);
      if (!envelope.success) return skip('envelope_invalid', 400);
      if (envelope.data.eventType !== 'message') return skip('event_unsupported', 200);
      const parsed = inbound.safeParse(payload);
      if (!parsed.success) return skip('message_invalid', 400);
      const message = parsed.data;
      if (
        (message.channelType && message.channelType.toLowerCase() !== 'whatsapp') ||
        (message.channelId
          ? message.channelId !== saved.data.channelId
          : !saved.data.phoneNumber ||
            !message.channelPhoneNumber ||
            normalizedPhone(message.channelPhoneNumber) !==
              normalizedPhone(saved.data.phoneNumber))
      )
        return skip('channel_mismatch', 403);
      const event = {
        channelId: saved.data.channelId,
        conversationId: message.conversationId,
        messageId: message.id,
        messageType: message.type,
        createdAt: message.created,
        text: message.text ?? undefined,
        message
      };
      return {
        // Automatic subscriptions route by the verified registration rather than connection matchers.
        events: [{ payload: event, matchers: [], idempotencyKey: idOf(event) }],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => []) // Automatic subscriptions route by target.
  .build();

export const messageReceived = SlateTrigger.create(spec, {
  key: 'message_received',
  name: 'WhatsApp Message Received'
})
  .triggerGroup(messageEvents)
  .input(eventSchema)
  .output(eventSchema)
  .matches(payload => eventSchema.safeParse(payload).success)
  .eventAttributes(['channelId', 'conversationId', 'messageId', 'messageType'])
  .map(async ({ input }) => ({ type: 'message.received', id: idOf(input), output: input }))
  .build();
