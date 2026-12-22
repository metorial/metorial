import { randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const payloads = {
  USER_JOIN: z.object({ id: z.string(), name: z.string(), email: z.string() }),
  EVENT_RSVP: z.object({
    eventID: z.string(),
    email: z.string(),
    userID: z.string().nullish()
  }),
  THREAD_CREATE: z.object({ id: z.string(), channelID: z.string() })
};
type Action = keyof typeof payloads;
const action = z.enum(['USER_JOIN', 'EVENT_RSVP', 'THREAD_CREATE']);
const eventSchema = z.object({ action, data: z.record(z.string(), z.unknown()) });
const targetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('community') }),
  z.object({ kind: z.literal('channel'), channelId: z.string().min(1) })
]);
const registration = z.object({
  target: targetSchema,
  token: z.string().min(1),
  webhooks: z.array(z.object({ id: z.string().min(1), action })).min(1)
});
const createdSchema = z.object({ id: z.string().min(1) });
const hooksSchema = z.array(z.looseObject({ id: z.string() }));

const identifier = (target: z.infer<typeof targetSchema>) =>
  target.kind === 'community'
    ? 'heartbeat:community'
    : `heartbeat:channel:${target.channelId}`;

const removeHooks = async (client: Client, ids: string[]) => {
  const list = async () =>
    new Set(
      parseWithServiceError(
        hooksSchema,
        await client.listWebhooks(),
        'Heartbeat returned an invalid webhook list.'
      ).map(hook => hook.id)
    );
  const existing = await list();
  for (const id of ids) {
    if (!existing.has(id)) continue;
    try {
      await client.deleteWebhook(id);
    } catch (error) {
      if ((await list()).has(id)) throw error;
    }
  }
};

export const communityEvents = triggerGroup(spec, {
  key: 'community_events',
  name: 'Community Events',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw createApiServiceError('Invalid Heartbeat target page token.');
        const channels = await new Client(ctx.auth).listChannels();
        const posts: {
          name: string;
          webhookTargetIdentifier: string;
          webhookTargetPayload: z.infer<typeof targetSchema>;
          targetOwnership: 'single_user';
          metadata: Record<string, unknown>;
        }[] = channels.data
          .filter(channel => channel.channelType === 'thread')
          .map(channel => ({
            name: `New posts in ${channel.name}`,
            webhookTargetIdentifier: identifier({ kind: 'channel', channelId: channel.id }),
            webhookTargetPayload: { kind: 'channel', channelId: channel.id },
            targetOwnership: 'single_user',
            metadata: { channelId: channel.id }
          }));
        return {
          targets: [
            {
              name: 'Community members and RSVPs',
              webhookTargetIdentifier: 'heartbeat:community',
              webhookTargetPayload: { kind: 'community' },
              metadata: {},
              targetOwnership: 'single_user' as const
            },
            ...posts
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const target = parseWithServiceError(
          targetSchema,
          ctx.input.webhookTargetPayload,
          'Invalid Heartbeat webhook target.'
        );
        if (identifier(target) !== ctx.input.webhookTargetIdentifier)
          throw createApiServiceError('The Heartbeat webhook target does not match.');
        const client = new Client(ctx.auth);
        const token = randomBytes(32).toString('hex');
        const actions: { name: Action; filter?: { channelID: string } }[] =
          target.kind === 'community'
            ? [{ name: 'USER_JOIN' }, { name: 'EVENT_RSVP' }]
            : [{ name: 'THREAD_CREATE', filter: { channelID: target.channelId } }];
        const webhooks: { id: string; action: Action }[] = [];
        try {
          for (const item of actions) {
            const url = new URL(ctx.input.webhookUrl);
            url.searchParams.set('action', item.name);
            url.searchParams.set('token', token);
            const created = parseWithServiceError(
              createdSchema,
              await client.createWebhook(item, url.toString()),
              'Heartbeat did not confirm the new webhook.'
            );
            webhooks.push({ id: created.id, action: item.name });
          }
        } catch (error) {
          await removeHooks(
            client,
            webhooks.map(hook => hook.id)
          );
          throw error;
        }
        return {
          webhookRegistrationIdentifier: identifier(target),
          webhookRegistrationPayload: { target, token, webhooks }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Heartbeat webhook registration.'
        );
        await removeHooks(
          new Client(ctx.auth),
          saved.webhooks.map(hook => hook.id)
        );
      }
    },
    process: async ctx => {
      const reject = (reason: string, status: number) => {
        const code = `heartbeat_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, body: '' });
      };
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST') return reject('method_invalid', 405);
      // Heartbeat does not sign deliveries; the secret query token authenticates them.
      const params = new URL(request.url).searchParams;
      if (!timingSafeStringEqual(saved.data.token, params.get('token') ?? ''))
        return reject('token_invalid', 401);
      const name = action.safeParse(params.get('action'));
      if (!name.success || !saved.data.webhooks.some(hook => hook.action === name.data))
        return reject('event_unsupported', 200);
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return reject('body_invalid', 400);
      }
      const data = payloads[name.data].safeParse(body);
      if (!data.success) return reject('body_invalid', 400);
      const value = data.data;
      if (
        saved.data.target.kind === 'channel' &&
        'channelID' in value &&
        value.channelID !== saved.data.target.channelId
      )
        return reject('channel_mismatch', 403);
      return {
        events: [
          {
            payload: { action: name.data, data: value },
            idempotencyKey: `heartbeat:${name.data}:${
              'id' in value ? value.id : `${value.eventID}:${value.email}`
            }`,
            matchers: []
          }
        ],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async () => []) // Automatic webhooks route by target subscription.
  .build();

const matches = (name: Action) => (value: unknown) =>
  eventSchema.safeParse(value).data?.action === name;

export const memberJoined = SlateTrigger.create(spec, {
  key: 'member_joined',
  name: 'Member Joined',
  description: 'A new member joined the community.'
})
  .triggerGroup(communityEvents)
  .input(eventSchema)
  .output(z.object({ userId: z.string(), name: z.string(), email: z.string() }))
  .eventAttributes(['userId'])
  .matches(matches('USER_JOIN'))
  .map(async ({ input }) => {
    const user = payloads.USER_JOIN.parse(input.data);
    return {
      type: 'member.joined',
      id: user.id,
      output: { userId: user.id, name: user.name, email: user.email }
    };
  })
  .build();

export const eventRsvp = SlateTrigger.create(spec, {
  key: 'event_rsvp',
  name: 'Event RSVP',
  description: 'A member or guest responded to a community event.'
})
  .triggerGroup(communityEvents)
  .input(eventSchema)
  .output(z.object({ eventId: z.string(), email: z.string(), userId: z.string().nullable() }))
  .eventAttributes(['eventId'])
  .matches(matches('EVENT_RSVP'))
  .map(async ({ input }) => {
    const rsvp = payloads.EVENT_RSVP.parse(input.data);
    return {
      type: 'event.rsvp',
      id: `${rsvp.eventID}:${rsvp.email}`,
      output: { eventId: rsvp.eventID, email: rsvp.email, userId: rsvp.userID ?? null }
    };
  })
  .build();

export const threadCreated = SlateTrigger.create(spec, {
  key: 'thread_created',
  name: 'Post Created',
  description: 'A new post was created in a watched channel.'
})
  .triggerGroup(communityEvents)
  .input(eventSchema)
  .output(z.object({ threadId: z.string(), channelId: z.string() }))
  .eventAttributes(['channelId'])
  .matches(matches('THREAD_CREATE'))
  .map(async ({ input }) => {
    const thread = payloads.THREAD_CREATE.parse(input.data);
    return {
      type: 'thread.created',
      id: thread.id,
      output: { threadId: thread.id, channelId: thread.channelID }
    };
  })
  .build();
