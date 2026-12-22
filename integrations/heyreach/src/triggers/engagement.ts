import { createHash, randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const kinds = {
  reply_received: 'EVERY_MESSAGE_REPLY_RECEIVED',
  connection_request_accepted: 'CONNECTION_REQUEST_ACCEPTED'
} as const;
type Kind = keyof typeof kinds;
const names = Object.keys(kinds) as Kind[];
const object = z.record(z.string(), z.unknown());
const eventSchema = z.object({
  kind: z.enum(['reply_received', 'connection_request_accepted']),
  eventId: z.string(),
  occurredAt: z.string().nullable(),
  conversationId: z.string().nullable(),
  lead: object.nullable(),
  sender: object.nullable(),
  campaign: object.nullable(),
  recentMessages: z.array(object)
});
const delivery = z.object({
  correlation_id: z.string().nullish(),
  timestamp: z.string().nullish(),
  conversation_id: z.string().nullish(),
  lead: object.nullish(),
  sender: object.nullish(),
  campaign: object.nullish(),
  recent_messages: z.array(object).nullish()
});
const registration = z.object({
  secret: z.string().min(32),
  url: z.string(),
  webhookIds: z.array(z.number().int())
});
const hookList = z.object({
  totalCount: z.number(),
  items: z.array(z.object({ id: z.number().int(), webhookUrl: z.string().nullish() }))
});

const listHooks = async (client: Client) => {
  const hooks: z.infer<typeof hookList>['items'] = [];
  for (let page = 0; page < 20; page++) {
    const result = parseWithServiceError(
      hookList,
      await client.getAllWebhooks(100, page * 100),
      'HeyReach returned an invalid webhook list.'
    );
    hooks.push(...result.items);
    if (result.items.length < 100 || hooks.length >= result.totalCount) {
      return { hooks, complete: true };
    }
  }
  return { hooks, complete: false };
};

const removeHooks = async (client: Client, ids: number[]) => {
  for (const id of ids) {
    try {
      await client.deleteWebhook(id);
    } catch (error) {
      if (getUpstreamErrorStatus(error) !== 404) throw error;
      const listed = await listHooks(client);
      if (!listed.complete || listed.hooks.some(hook => hook.id === id)) throw error;
    }
  }
};

export const engagementEvents = triggerGroup(spec, {
  key: 'engagement',
  name: 'Outreach Engagement',
  description: 'Replies and accepted connection requests across all campaigns.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null) {
          throw createApiServiceError('Invalid HeyReach target page token.');
        }
        return {
          targets: [
            {
              name: 'HeyReach workspace',
              webhookTargetIdentifier: seenEntryKey(ctx.auth.token),
              webhookTargetPayload: {},
              metadata: {},
              targetOwnership: 'single_user' as const
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        if (ctx.input.webhookTargetIdentifier !== seenEntryKey(ctx.auth.token)) {
          throw createApiServiceError('The HeyReach API key changed. Reconnect and retry.');
        }
        const client = new Client({ token: ctx.auth.token });
        const secret = randomBytes(32).toString('hex');
        const webhookIds: number[] = [];
        try {
          for (const kind of names) {
            const url = new URL(ctx.input.webhookUrl);
            url.searchParams.set('event', kind);
            url.searchParams.set('token', secret);
            // HeyReach limits webhook names to 25 characters.
            const created = await client.createWebhook({
              webhookName: `${kind === 'reply_received' ? 'Replies' : 'Accepted'} ${secret.slice(0, 8)}`,
              webhookUrl: url.href,
              eventType: kinds[kind]
            });
            const direct = z.object({ webhookId: z.number().int() }).safeParse(created);
            const id = direct.success
              ? direct.data.webhookId
              : (await listHooks(client)).hooks.find(hook => hook.webhookUrl === url.href)?.id;
            if (id === undefined) {
              throw createApiServiceError('HeyReach did not confirm the new webhook.');
            }
            webhookIds.push(id);
          }
        } catch (error) {
          await removeHooks(client, webhookIds);
          throw error;
        }
        return {
          webhookRegistrationIdentifier: webhookIds.join(','),
          webhookRegistrationPayload: { secret, url: ctx.input.webhookUrl, webhookIds }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved HeyReach webhook registration.'
        );
        await removeHooks(new Client({ token: ctx.auth.token }), saved.webhookIds);
      }
    },
    process: async ctx => {
      const reject = (reason: string, status: number) =>
        skipWebhook(`heyreach_webhook_${reason}`, { status });
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST') return reject('method_invalid', 405);
      const query = new URL(request.url).searchParams;
      if (!timingSafeStringEqual(saved.data.secret, query.get('token'))) {
        return reject('token_invalid', 401);
      }
      const kind = z
        .enum(['reply_received', 'connection_request_accepted'])
        .safeParse(query.get('event'));
      if (!kind.success) return reject('event_unsupported', 200);
      const raw = await request.text();
      let body: unknown;
      try {
        body = JSON.parse(raw);
      } catch {
        return reject('body_invalid', 400);
      }
      const parsed = delivery.safeParse(body);
      if (!parsed.success) return reject('body_unrecognized', 200);
      const data = parsed.data;
      if (!data.lead && !data.sender) return reject('body_unrecognized', 200);
      const eventId = data.correlation_id || createHash('sha256').update(raw).digest('hex');
      return {
        events: [
          {
            payload: {
              kind: kind.data,
              eventId,
              occurredAt: data.timestamp ?? null,
              conversationId: data.conversation_id ?? null,
              lead: data.lead ?? null,
              sender: data.sender ?? null,
              campaign: data.campaign ?? null,
              recentMessages: data.recent_messages ?? []
            },
            matchers: [],
            idempotencyKey: `${kind.data}:${eventId}`
          }
        ],
        response: { status: 200 }
      };
    }
  })
  // Automatic webhooks route by target subscription.
  .routingMatchers(async () => [])
  .build();

export const engagementTriggers = (
  [
    ['reply_received', 'Reply Received', 'reply.received'],
    [
      'connection_request_accepted',
      'Connection Request Accepted',
      'connection_request.accepted'
    ]
  ] as const
).map(([kind, name, type]) =>
  SlateTrigger.create(spec, {
    key: kind,
    name,
    description:
      kind === 'reply_received'
        ? 'A lead replied with a LinkedIn message or InMail.'
        : 'A lead accepted a connection request.'
  })
    .triggerGroup(engagementEvents)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['conversationId'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.kind === kind;
    })
    .map(async ({ input }) => ({ type, id: input.eventId, output: input }))
    .build()
);
