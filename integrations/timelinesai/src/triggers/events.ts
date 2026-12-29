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
import { Client, numericId } from '../lib/client';
import { spec } from '../spec';

const tokenParam = 'receiver_token';
const eventTypes = ['message:received:new', 'chat:new'] as const;
const registration = z.object({
  webhookIds: z.array(z.number().int().positive()).min(1),
  secret: z.string().min(1)
});
const workspaceInfo = z.object({ data: z.object({ workspace_id: z.string().min(1) }) });
const text = z.string().nullish();
const account = z.looseObject({ phone: text });
const messageEvent = z.looseObject({
  event_type: z.literal('message:received:new'),
  chat: z.looseObject({
    chat_id: z.number().int(),
    full_name: text,
    phone: text,
    is_group: z.boolean().nullish(),
    chat_url: text
  }),
  whatsapp_account: account.nullish(),
  message: z.looseObject({
    message_uid: z.string().min(1),
    text,
    timestamp: text,
    sender: z.looseObject({ full_name: text, phone: text }).nullish(),
    attachments: z
      .array(z.looseObject({ filename: text, mimetype: text, temporary_download_url: text }))
      .nullish()
  })
});
const chatEvent = z.looseObject({
  event_type: z.literal('chat:new'),
  // The provider publishes no chat:new example, so both chat field spellings are accepted.
  chat: z.looseObject({
    chat_id: z.number().int().nullish(),
    id: z.number().int().nullish(),
    full_name: text,
    name: text,
    phone: text,
    is_group: z.boolean().nullish(),
    chat_url: text,
    created_timestamp: text
  }),
  whatsapp_account: account.nullish()
});
const event = z.discriminatedUnion('event_type', [messageEvent, chatEvent]);
const chatId = (chat: z.infer<typeof chatEvent>['chat']) => chat.chat_id ?? chat.id ?? null;
// https://timelines.ai/docs/public-api-reference/workspace-info-and-all-current-quotas-and-utilization-stats
const getWorkspaceId = async (client: Client) =>
  parseWithServiceError(
    workspaceInfo,
    await client.getWorkspace(),
    'TimelinesAI did not return the workspace ID.'
  ).data.workspace_id;

// https://timelines.ai/docs/webhook-reference/overview
export const workspaceEvents = triggerGroup(spec, {
  key: 'workspace_events',
  name: 'Workspace Events',
  description: 'Receive new incoming WhatsApp messages and new chats.',
  eventSchema: event
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        // Webhooks belong to one workspace, so its ID keeps shared hooks apart.
        const workspaceId = await getWorkspaceId(new Client(ctx.auth));
        return {
          targets: [
            {
              webhookTargetIdentifier: workspaceId,
              webhookTargetPayload: {},
              name: 'TimelinesAI workspace',
              metadata: {},
              targetOwnership: 'multi_user' as const
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const client = new Client(ctx.auth);
        if ((await getWorkspaceId(client)) !== ctx.input.webhookTargetIdentifier) {
          throw createApiServiceError(
            'The TimelinesAI API token now belongs to a different workspace.'
          );
        }
        const secret = randomBytes(32).toString('hex');
        const receiver = new URL(ctx.input.webhookUrl);
        receiver.searchParams.set(tokenParam, secret);
        const webhookIds: number[] = [];
        try {
          for (const eventType of eventTypes) {
            const response = await client.createWebhook({
              eventType,
              url: receiver.toString(),
              enabled: true
            });
            webhookIds.push(numericId(response?.data?.id));
          }
        } catch (error) {
          await Promise.allSettled(webhookIds.map(id => client.deleteWebhook(id)));
          throw createApiServiceError(
            'TimelinesAI could not create the webhooks. Check the workspace webhook limit and try again.',
            { upstreamStatus: getUpstreamErrorStatus(error) }
          );
        }
        return {
          webhookRegistrationIdentifier: webhookIds.join(':'),
          webhookRegistrationPayload: { webhookIds, secret }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid TimelinesAI webhook registration.'
        );
        const client = new Client(ctx.auth);
        for (const id of saved.webhookIds) {
          try {
            await client.deleteWebhook(id);
          } catch (error) {
            if (getUpstreamErrorStatus(error) !== 404) throw error;
          }
        }
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (reason: string, status: number) => {
        const code = `timelinesai_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('invalid_registration', 500);
      if (request.method !== 'POST') return reject('method_not_allowed', 405);
      // TimelinesAI does not sign deliveries, so the receive URL carries a secret.
      const token = new URL(request.url).searchParams.get(tokenParam);
      if (!token || !timingSafeStringEqual(token, saved.data.secret))
        return reject('token_invalid', 401);
      let raw: unknown;
      try {
        raw = JSON.parse(await request.text());
      } catch {
        return reject('invalid_json', 400);
      }
      const envelope = z.looseObject({ event_type: z.string() }).safeParse(raw);
      if (!envelope.success) return reject('invalid_envelope', 400);
      if (!eventTypes.some(type => type === envelope.data.event_type))
        return reject('unsupported_event', 200);
      const parsed = event.safeParse(raw);
      if (!parsed.success) return reject('invalid_event', 400);
      const payload = parsed.data;
      if (payload.event_type === 'chat:new' && chatId(payload.chat) === null)
        return reject('invalid_event', 400);
      const idempotencyKey =
        payload.event_type === 'chat:new'
          ? `chat:${chatId(payload.chat)}`
          : `message:${payload.message.message_uid}`;
      // Automatic routing uses the verified registration's target subscription.
      return {
        events: [{ payload, idempotencyKey, matchers: [] }],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => [])
  .build();

const chatOutput = z.object({
  chatId: z.number(),
  chatName: z.string().nullable(),
  chatPhone: z.string().nullable(),
  isGroup: z.boolean(),
  chatUrl: z.string().nullable(),
  whatsappAccountPhone: z.string().nullable()
});

export const messageReceived = SlateTrigger.create(spec, {
  key: 'message_received',
  name: 'Message Received',
  description: 'Runs when a new incoming WhatsApp message arrives.'
})
  .triggerGroup(workspaceEvents)
  .input(messageEvent)
  .output(
    chatOutput.extend({
      messageUid: z.string(),
      text: z.string().nullable(),
      sentAt: z.string().nullable(),
      senderName: z.string().nullable(),
      senderPhone: z.string().nullable(),
      attachments: z.array(
        z.object({
          filename: z.string().nullable(),
          mimeType: z.string().nullable(),
          temporaryDownloadUrl: z.string().nullable()
        })
      )
    })
  )
  .eventAttributes(['chatId', 'isGroup', 'whatsappAccountPhone'])
  .matches(value => messageEvent.safeParse(value).success)
  .map(async ({ input }) => ({
    type: 'message.received',
    id: input.message.message_uid,
    output: {
      chatId: input.chat.chat_id,
      chatName: input.chat.full_name ?? null,
      chatPhone: input.chat.phone ?? null,
      isGroup: input.chat.is_group ?? false,
      chatUrl: input.chat.chat_url ?? null,
      whatsappAccountPhone: input.whatsapp_account?.phone ?? null,
      messageUid: input.message.message_uid,
      text: input.message.text ?? null,
      sentAt: input.message.timestamp ?? null,
      senderName: input.message.sender?.full_name ?? null,
      senderPhone: input.message.sender?.phone ?? null,
      attachments: (input.message.attachments ?? []).map(file => ({
        filename: file.filename ?? null,
        mimeType: file.mimetype ?? null,
        temporaryDownloadUrl: file.temporary_download_url ?? null
      }))
    }
  }))
  .build();

export const chatCreated = SlateTrigger.create(spec, {
  key: 'chat_created',
  name: 'Chat Created',
  description: 'Runs when a new direct or group chat appears.'
})
  .triggerGroup(workspaceEvents)
  .input(chatEvent)
  .output(chatOutput.extend({ createdAt: z.string().nullable() }))
  .eventAttributes(['chatId', 'isGroup', 'whatsappAccountPhone'])
  .matches(value => chatEvent.safeParse(value).success)
  .map(async ({ input }) => ({
    type: 'chat.created',
    id: `chat:${chatId(input.chat)}`,
    output: {
      chatId: chatId(input.chat)!,
      chatName: input.chat.full_name ?? input.chat.name ?? null,
      chatPhone: input.chat.phone ?? null,
      isGroup: input.chat.is_group ?? false,
      chatUrl: input.chat.chat_url ?? null,
      whatsappAccountPhone: input.whatsapp_account?.phone ?? null,
      createdAt: input.chat.created_timestamp ?? null
    }
  }))
  .build();
