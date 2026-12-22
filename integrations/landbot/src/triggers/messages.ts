import { randomBytes, randomUUID } from 'node:crypto';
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
import { PlatformClient } from '../lib/client';
import { spec } from '../spec';

const pageSize = 100;
const maxPages = 10;
const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const target = z.object({ channelId: id });
const registration = target.extend({
  hookId: id,
  token: z.string().regex(/^[a-f0-9]{64}$/)
});
const channel = z.object({ id, name: z.string(), active: z.boolean() });
const channels = z.object({
  success: z.literal(true),
  total: z.number().int().nonnegative(),
  channels: z.array(channel)
});
// https://dev.landbot.io/api-reference/platform/models/Hook
const listedHook = z.object({
  id,
  url: z.string(),
  name: z.string().nullish(),
  token: z.string().nullish(),
  channel_id: id
});
const listedHooks = z.object({ success: z.literal(true), hooks: z.array(listedHook) });
const createdHook = listedHook.extend({
  name: z.string().min(1),
  token: registration.shape.token
});
const createdResponse = z.object({ success: z.literal(true), hook: createdHook });
const pageOffset = z
  .number()
  .int()
  .min(pageSize)
  .max(pageSize * (maxPages - 1))
  .refine(offset => offset % pageSize === 0);

// https://dev.landbot.io/api-reference/platform/webhook/post/message
const message = z.object({
  type: z.string().min(1),
  timestamp: z.number().finite(),
  data: z.record(z.string(), z.unknown()),
  sender: z
    .object({
      id: z.number().int().nullish(),
      type: z.enum(['customer', 'bot', 'agent', 'sys'])
    })
    .passthrough(),
  customer: z.object({ id }).passthrough(),
  channel: z.object({ id }).passthrough(),
  _raw: z.object({ uuid: z.string().min(1).max(128) }).passthrough()
});
const envelope = z.object({ messages: z.tuple([message]) });
const assignment = message.extend({
  type: z.literal('event'),
  data: z
    .object({ action: z.enum(['assign', 'unassign']), agent_id: z.number().nullish() })
    .passthrough()
});
const output = z.object({
  messageId: z.string(),
  channelId: id,
  customerId: id,
  senderType: message.shape.sender.shape.type,
  messageType: z.string(),
  timestamp: z.number(),
  message
});
const targetId = (channelId: number) => `channel:${channelId}`;

async function requireChannel(client: PlatformClient, channelId: number) {
  const result = parseWithServiceError(
    z.object({ success: z.literal(true), channel }),
    await client.getChannel(channelId),
    'Landbot returned an invalid channel.'
  );
  if (result.channel.id !== channelId) {
    throw createApiServiceError('The Landbot channel identity changed.');
  }
  return result.channel;
}

async function removeHook(client: PlatformClient, channelId: number, hookId: number) {
  try {
    await client.deleteMessageHook(channelId, hookId);
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;
    const result = parseWithServiceError(
      listedHooks,
      await client.listMessageHooks(channelId),
      'Landbot returned an invalid message hook list.'
    );
    if (result.hooks.some(hook => hook.id === hookId)) throw error;
  }
}

type RequestedHook = { url: string; name: string; token: string; channel_id: number };

function ownsHook(hook: z.infer<typeof listedHook>, requested: RequestedHook) {
  return (
    hook.channel_id === requested.channel_id &&
    hook.name === requested.name &&
    timingSafeStringEqual(requested.token, hook.token)
  );
}

async function findOwnedHooks(client: PlatformClient, requested: RequestedHook) {
  const { hooks } = parseWithServiceError(
    listedHooks,
    await client.listMessageHooks(requested.channel_id),
    'Landbot returned an invalid message hook list during registration reconciliation.'
  );
  const owned = new Map<number, boolean>();
  for (const hook of hooks) {
    if (ownsHook(hook, requested)) {
      owned.set(hook.id, (owned.get(hook.id) ?? true) && hook.url === requested.url);
    }
  }
  return owned;
}

export const channelMessages = triggerGroup(spec, {
  key: 'channel_messages',
  name: 'Channel Messages',
  description: 'Watch new messages and agent assignment changes in active channels.',
  eventSchema: message
})
  // Automatic hooks route through the verified channel's target subscriptions.
  .routingMatchers(async () => [])
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        const offset =
          ctx.input.pageToken == null
            ? 0
            : parseWithServiceError(
                pageOffset,
                ctx.input.pageToken,
                'Invalid Landbot channel page token.'
              );
        const client = new PlatformClient(ctx.auth.token);
        const page = parseWithServiceError(
          channels,
          await client.listChannels({ active: true, offset, limit: pageSize }),
          'Landbot returned an invalid channel page.'
        );
        const targets = [
          ...new Map(
            page.channels
              .filter(channel => channel.active)
              .map(channel => [channel.id, channel])
          ).values()
        ].map(channel => ({
          webhookTargetIdentifier: targetId(channel.id),
          name: channel.name || `Channel ${channel.id}`,
          metadata: { channelId: channel.id },
          webhookTargetPayload: { channelId: channel.id },
          targetOwnership: 'multi_user' as const
        }));
        const nextOffset = offset + pageSize;
        const hasMore = page.total > nextOffset;
        const isPartial = hasMore && nextOffset >= pageSize * maxPages;
        if (isPartial) ctx.warn('landbot_channel_discovery_limit');
        return {
          targets,
          nextPageToken: hasMore && !isPartial ? nextOffset : null,
          isPartial
        };
      },
      webhookRegister: async ctx => {
        const { channelId } = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Landbot channel target.'
        );
        if (ctx.input.webhookTargetIdentifier !== targetId(channelId)) {
          throw createApiServiceError('The Landbot channel target does not match.');
        }
        const url = z
          .string()
          .url()
          .refine(value => {
            if (!URL.canParse(value)) return false;
            const parsed = new URL(value);
            return (
              parsed.protocol === 'https:' &&
              !parsed.username &&
              !parsed.password &&
              !parsed.hash
            );
          });
        const callback = parseWithServiceError(
          url,
          ctx.input.webhookUrl,
          'Landbot needs an HTTPS webhook URL.'
        );
        const client = new PlatformClient(ctx.auth.token);
        if (!(await requireChannel(client, channelId)).active) {
          throw createApiServiceError('The Landbot channel is no longer active.');
        }
        const token = randomBytes(32).toString('hex');
        const name = `Message events ${randomUUID()}`;
        const requested = { url: callback, token, name, channel_id: channelId };
        const registrationResult = (hookId: number) => ({
          webhookRegistrationIdentifier: `${targetId(channelId)}:hook:${hookId}`,
          webhookRegistrationPayload: { channelId, hookId, token }
        });
        let response: unknown;
        try {
          response = await client.createMessageHook(channelId, { url: callback, token, name });
        } catch (error) {
          const status = getUpstreamErrorStatus(error);
          if (status !== undefined && status < 500 && status !== 408) throw error;
          // A timeout or server error can arrive after the write. Only adopt an exact,
          // unique match from an authorized list; never trust an ID from an error body.
          const owned = await findOwnedHooks(client, requested);
          const exact = [...owned].filter(([, matches]) => matches);
          const adopted = exact.length === 1 ? exact[0]?.[0] : undefined;
          for (const candidate of owned.keys()) {
            if (candidate !== adopted) await removeHook(client, channelId, candidate);
          }
          if (adopted !== undefined) return registrationResult(adopted);
          throw error;
        }
        const result = createdResponse.safeParse(response);
        if (
          result.success &&
          ownsHook(result.data.hook, requested) &&
          result.data.hook.url === requested.url
        ) {
          return registrationResult(result.data.hook.id);
        }
        // A malformed or mismatched success response cannot establish ownership.
        // The authorized list must confirm our channel, generated name, and secret.
        for (const hookId of (await findOwnedHooks(client, requested)).keys()) {
          await removeHook(client, channelId, hookId);
        }
        throw createApiServiceError(
          'Landbot did not confirm the requested webhook configuration.'
        );
      },
      webhookUnregister: async ctx => {
        const { channelId, hookId } = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Landbot message hook.'
        );
        const client = new PlatformClient(ctx.auth.token);
        await requireChannel(client, channelId);
        await removeHook(client, channelId, hookId);
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const saved = registration.safeParse(webhookRegistrationPayload);
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `landbot_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      if (!saved.success) return reject('invalid_registration', 500);
      if (request.method !== 'POST')
        return reject('method_not_allowed', 405, { Allow: 'POST' });
      // Landbot supplies a static header token, without a signature or replay timestamp.
      const authorization = request.headers.get('authorization');
      if (!timingSafeStringEqual(`Token ${saved.data.token}`, authorization)) {
        return reject('invalid_authorization', 401);
      }
      let payload: unknown;
      try {
        payload = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return reject('invalid_json', 400);
      }
      const checked = envelope.safeParse(payload);
      if (!checked.success) return reject('invalid_payload', 400);
      const [event] = checked.data.messages;
      if (event.channel.id !== saved.data.channelId) return reject('channel_mismatch', 403);
      if (event.type === 'event' && !assignment.safeParse(event).success) {
        return reject('unsupported_event', 200);
      }
      return {
        events: [{ payload: event, matchers: [], idempotencyKey: event._raw.uuid }],
        response: { status: 200, body: '' }
      };
    }
  })
  .build();

export const messageReceived = SlateTrigger.create(spec, {
  key: 'message_received',
  name: 'Message Received'
})
  .triggerGroup(channelMessages)
  .input(message)
  .output(output)
  .eventAttributes(['channelId', 'customerId', 'senderType', 'messageType'])
  .matches(payload => {
    const parsed = message.safeParse(payload);
    return parsed.success && parsed.data.type !== 'event';
  })
  .map(async ({ input }) => ({
    type: 'message.received',
    id: input._raw.uuid,
    output: {
      messageId: input._raw.uuid,
      channelId: input.channel.id,
      customerId: input.customer.id,
      senderType: input.sender.type,
      messageType: input.type,
      timestamp: input.timestamp,
      message: input
    }
  }))
  .build();

const assignmentOutput = z.object({
  messageId: z.string(),
  channelId: id,
  customerId: id,
  agentId: z.number().nullish(),
  timestamp: z.number(),
  message: assignment
});

function agentAssignmentTrigger(action: 'assign' | 'unassign') {
  const isAssignment = action === 'assign';
  return SlateTrigger.create(spec, {
    key: isAssignment ? 'agent_assigned' : 'agent_unassigned',
    name: isAssignment ? 'Agent Assigned' : 'Agent Unassigned'
  })
    .triggerGroup(channelMessages)
    .input(assignment)
    .output(assignmentOutput)
    .eventAttributes(['channelId', 'customerId', 'agentId'])
    .matches(payload => {
      const parsed = assignment.safeParse(payload);
      return parsed.success && parsed.data.data.action === action;
    })
    .map(async ({ input }) => ({
      type: isAssignment ? 'agent.assigned' : 'agent.unassigned',
      id: input._raw.uuid,
      output: {
        messageId: input._raw.uuid,
        channelId: input.channel.id,
        customerId: input.customer.id,
        agentId: input.data.agent_id,
        timestamp: input.timestamp,
        message: input
      }
    }))
    .build();
}

export const agentAssigned = agentAssignmentTrigger('assign');
export const agentUnassigned = agentAssignmentTrigger('unassign');
