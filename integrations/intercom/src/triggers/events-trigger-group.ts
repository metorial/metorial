import {
  allOf,
  anyOf,
  getUpstreamErrorStatus,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from '@slates/provider';
import { z } from 'zod';
import { Client } from '../lib/client';
import { intercomServiceError } from '../lib/errors';
import { spec } from '../spec';

let id = z.string().min(1).max(256);
let referenceId = z.union([id, z.number().int().nonnegative()]).nullish();
let workspaceId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
let timestamp = z.number().int().positive();
let userConfig = z.object({
  workspaceId: workspaceId.describe('Workspace ID from your Intercom workspace URL.'),
  clientSecret: z
    .string()
    .trim()
    .min(1)
    .max(4096)
    .describe('Client secret from the Basic Info page of the app that sends the webhooks.')
});
let envelope = z.object({
  type: z.literal('notification_event'),
  id,
  app_id: workspaceId,
  topic: z.string(),
  created_at: timestamp.optional(),
  first_sent_at: z.number().int().nonnegative().optional(),
  data: z.object({ item: z.looseObject({ type: z.string() }) })
});
let event = envelope.extend({ created_at: timestamp });
let conversationItem = z.object({
  type: z.literal('conversation'),
  id,
  title: z.string().nullish(),
  state: z.string().nullish(),
  open: z.boolean().nullish(),
  admin_assignee_id: referenceId,
  team_assignee_id: referenceId,
  source: z.object({ author: z.object({ id: referenceId }).nullish() }).nullish()
});
let ticketItem = z.object({
  type: z.literal('ticket'),
  id,
  ticket_id: id.nullish(),
  // A string before API version 2.11, a ticket state object from then on.
  ticket_state: z
    .union([
      z.string(),
      z.looseObject({ category: z.string().nullish(), internal_label: z.string().nullish() })
    ])
    .nullish(),
  category: z.string().nullish(),
  admin_assignee_id: referenceId,
  team_assignee_id: referenceId
});
let conversationEvent = event.extend({ data: z.object({ item: conversationItem }) });
let ticketEvent = event.extend({ data: z.object({ item: ticketItem }) });
let createdTopics = ['conversation.user.created', 'conversation.admin.single.created'];
let repliedTopics = [
  'conversation.user.replied',
  'conversation.admin.replied',
  'conversation.operator.replied'
];
let closedTopics = ['conversation.admin.closed'];
let conversationTopics = new Set([...createdTopics, ...repliedTopics, ...closedTopics]);
let workspaceIdentityScopes = anyOf('read_single_admin', 'read_admins');
let workspaceMatcher = (id: string) => ({ workspaceId: id });
let eventId = (e: z.infer<typeof envelope>) => `${e.app_id}:${e.id}`;

export let intercomEvents = triggerGroup(spec, {
  key: 'workspace_events',
  name: 'Intercom Workspace Events',
  description: 'Follow new conversations, replies, closed conversations, and new tickets.',
  eventSchema: event
})
  .webhook({
    manualRegistration: {
      userConfigSchema: userConfig,
      fullConfigSchema: userConfig,
      setup: async ctx => ({
        webhookSetupDocument: [
          '1. In your Intercom Developer Hub, open an app dedicated to the workspace you want to monitor. Enter your workspace ID and the app’s client secret from **Basic Info** below. This endpoint accepts only that workspace; use a different app and endpoint for each additional workspace.',
          '2. Complete this setup before you save the endpoint in Intercom. Intercom validates the endpoint when you save it, and the endpoint cannot receive that request before setup is complete.',
          `3. Under **Configure → Webhooks**, enter \`${ctx.input.webhookUrl}\`.`,
          `4. Subscribe to the desired topics: ${[...conversationTopics, 'ticket.created'].map(topic => `\`${topic}\``).join(', ')}. Grant the **Read conversations** or **Read tickets** permission for the topics you enable. \`conversation.operator.replied\` (Fin and bot replies) is available only if the app uses API version 2.14 or later. The connected credential also needs \`read_single_admin\` or \`read_admins\` so it can resolve its workspace.`
        ].join('\n'),
        partialWebhookRegistrationPayload: {}
      }),
      finish: async ctx => {
        let parsed = userConfig.safeParse(ctx.input.userWebhookRegistrationPayload);
        if (!parsed.success) {
          throw intercomServiceError(
            'Enter your Intercom workspace ID and app client secret.'
          );
        }
        return { webhookRegistrationPayload: parsed.data };
      }
    },
    process: async ctx => {
      let reject = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn(`intercom_webhook_${reason}`);
        return skipWebhook(`intercom_webhook_${reason}`, { status, headers, body: '' });
      };
      let saved = userConfig.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('invalid_registration', 500);
      let { request } = ctx.input;
      if (request.method === 'HEAD')
        return { events: [], response: { status: 200, body: '' } };
      if (request.method !== 'POST')
        return reject('method_not_allowed', 405, { Allow: 'HEAD, POST' });
      let signature = request.headers.get('x-hub-signature');
      if (!signature || !/^sha1=[a-f0-9]{40}$/.test(signature)) {
        return reject('signature_invalid', 401);
      }
      let body = new Uint8Array(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: saved.data.clientSecret,
          payload: body,
          signature,
          algorithm: 'sha1',
          digest: 'hex',
          prefix: 'sha1='
        })
      )
        return reject('signature_invalid', 401);
      let json: unknown;
      try {
        json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
      } catch {
        return reject('invalid_json', 400);
      }
      // Test deliveries have no notification ID.
      if (z.object({ topic: z.literal('ping') }).safeParse(json).success)
        return { events: [], response: { status: 200, body: '' } };
      let parsed = envelope.safeParse(json);
      if (!parsed.success) return reject('invalid_payload', 400);
      if (parsed.data.app_id !== saved.data.workspaceId) return reject('wrong_workspace', 403);
      let isConversation = conversationTopics.has(parsed.data.topic);
      if (!isConversation && parsed.data.topic !== 'ticket.created') {
        return reject('unsupported_topic', 200);
      }
      let validated = (isConversation ? conversationEvent : ticketEvent).safeParse(
        parsed.data
      );
      if (!validated.success) return reject('invalid_payload', 400);
      // Intercom can queue notifications. Prefer the signed first-attempt time over event age.
      let now = Date.now() / 1000;
      let sentAt = validated.data.first_sent_at || validated.data.created_at;
      if (sentAt < now - 86400 || sentAt > now + 300) return reject('stale_notification', 401);
      return {
        events: [
          {
            payload: validated.data,
            matchers: [workspaceMatcher(parsed.data.app_id)],
            idempotencyKey: eventId(parsed.data)
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx => {
    let client = new Client({
      token: ctx.auth.token,
      region: ctx.config.region
    });
    let response: unknown;
    try {
      response = await client.identifyAdmin();
    } catch (error) {
      let status = getUpstreamErrorStatus(error);
      if (status === 401 || status === 403) {
        throw intercomServiceError(
          'Intercom could not identify the workspace. Reconnect with a valid credential that has read_single_admin or read_admins permission.'
        );
      }
      throw error;
    }
    let result = z.object({ app: z.object({ id_code: workspaceId }) }).safeParse(response);
    if (!result.success)
      throw intercomServiceError('Intercom did not return a valid workspace ID.');
    return [workspaceMatcher(result.data.app.id_code)];
  })
  .build();

let baseOutput = z.object({ workspaceId, occurredAt: timestamp, topic: z.string() });
let conversationOutput = baseOutput.extend({
  conversationId: id,
  title: z.string().nullish(),
  state: z.string().nullish(),
  open: z.boolean().nullish(),
  adminAssigneeId: id.nullish(),
  teamAssigneeId: id.nullish(),
  sourceAuthorId: id.nullish()
});
let base = (input: z.infer<typeof event>) => ({
  workspaceId: input.app_id,
  occurredAt: input.created_at,
  topic: input.topic
});
let asString = (value: z.infer<typeof referenceId>) => (value == null ? value : String(value));
let makeConversationTrigger = (
  key: string,
  name: string,
  description: string,
  topics: string[]
) =>
  SlateTrigger.create(spec, { key, name, description })
    .scopes(allOf(workspaceIdentityScopes, 'read_conversations'))
    .triggerGroup(intercomEvents)
    .input(conversationEvent)
    .output(conversationOutput)
    .eventAttributes(['workspaceId', 'conversationId', 'state', 'teamAssigneeId', 'topic'])
    .matches(payload => {
      let result = conversationEvent.safeParse(payload);
      return result.success && topics.includes(result.data.topic);
    })
    .map(async ({ input }) => {
      let item = input.data.item;
      return {
        type: input.topic,
        id: eventId(input),
        output: {
          ...base(input),
          conversationId: item.id,
          title: item.title,
          state: item.state,
          open: item.open,
          adminAssigneeId: asString(item.admin_assignee_id),
          teamAssigneeId: asString(item.team_assignee_id),
          sourceAuthorId: asString(item.source?.author?.id)
        }
      };
    })
    .build();

export let conversationCreated = makeConversationTrigger(
  'conversation_created',
  'Conversation Created',
  'A contact or teammate starts a conversation.',
  createdTopics
);
export let conversationReplied = makeConversationTrigger(
  'conversation_replied',
  'Conversation Replied',
  'A contact, teammate, or bot replies to a conversation.',
  repliedTopics
);
export let conversationClosed = makeConversationTrigger(
  'conversation_closed',
  'Conversation Closed',
  'A teammate closes a conversation.',
  closedTopics
);
export let ticketCreated = SlateTrigger.create(spec, {
  key: 'ticket_created',
  name: 'Ticket Created',
  description: 'A new Intercom ticket is created.'
})
  .scopes(allOf(workspaceIdentityScopes, 'read_tickets'))
  .triggerGroup(intercomEvents)
  .input(ticketEvent)
  .output(
    baseOutput.extend({
      ticketId: id,
      ticketNumber: id.nullish(),
      state: z.string().nullish(),
      category: z.string().nullish(),
      adminAssigneeId: id.nullish(),
      teamAssigneeId: id.nullish()
    })
  )
  .eventAttributes(['workspaceId', 'ticketId', 'state', 'category'])
  .matches(payload => {
    let result = ticketEvent.safeParse(payload);
    return result.success && result.data.topic === 'ticket.created';
  })
  .map(async ({ input }) => {
    let item = input.data.item;
    return {
      type: input.topic,
      id: eventId(input),
      output: {
        ...base(input),
        ticketId: item.id,
        ticketNumber: item.ticket_id,
        state:
          typeof item.ticket_state === 'string'
            ? item.ticket_state
            : (item.ticket_state?.category ?? item.ticket_state?.internal_label),
        category: item.category,
        adminAssigneeId: asString(item.admin_assignee_id),
        teamAssigneeId: asString(item.team_assignee_id)
      }
    };
  })
  .build();
