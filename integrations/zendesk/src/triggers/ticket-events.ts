import {
  allOf,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from '@slates/provider';
import { z } from 'zod';
import { zendeskWebhookOAuthMethod, zendeskWebhookScopeRequirements } from '../auth';
import { spec } from '../spec';
import {
  registrationSchema,
  ticketTopics,
  webhookRegister,
  webhookTargetList,
  webhookUnregister
} from './registration';

let id = z.string().min(1).max(256);
let resourceId = z.union([z.string().regex(/^\d+$/), z.number().int().nonnegative()]);
let detailSchema = z.object({
  id: resourceId,
  subject: z.string().nullish(),
  status: z.string().nullish(),
  priority: z.string().nullish(),
  requester_id: resourceId.nullish(),
  assignee_id: resourceId.nullish(),
  organization_id: resourceId.nullish(),
  group_id: resourceId.nullish()
});
let envelope = z.object({
  id,
  account_id: z.number().int().positive(),
  type: z.string(),
  time: z.iso.datetime({ offset: true }),
  detail: z.looseObject({}),
  event: z.looseObject({})
});
let ticket = envelope.extend({ detail: detailSchema });
let created = ticket.extend({ type: z.literal(ticketTopics.created), event: z.object({}) });
let statusChanged = ticket.extend({
  type: z.literal(ticketTopics.statusChanged),
  event: z.object({ current: z.string().min(1), previous: z.string().min(1) })
});
let commentAdded = ticket.extend({
  type: z.literal(ticketTopics.commentAdded),
  event: z.object({
    comment: z.object({
      id: resourceId,
      body: z.string(),
      is_public: z.boolean(),
      author: z.object({ id: resourceId })
    })
  })
});
let ticketEvent = z.discriminatedUnion('type', [created, statusChanged, commentAdded]);
let supported = new Set<string>(Object.values(ticketTopics));
let eventId = (e: z.infer<typeof envelope>) => `${e.account_id}:${e.id}`;
let triggerAuthMethods = ['api_token', zendeskWebhookOAuthMethod];
let triggerScopes = allOf(...zendeskWebhookScopeRequirements);

export let zendeskTicketEvents = triggerGroup(spec, {
  key: 'ticket_events',
  name: 'Zendesk Ticket Events',
  description:
    'Receive new tickets, status changes, and new comments from your Zendesk account.',
  eventSchema: envelope
})
  .webhook({
    autoRegistration: { webhookTargetList, webhookRegister, webhookUnregister },
    process: async ctx => {
      let reject = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn(`zendesk_webhook_${reason}`);
        return skipWebhook(`zendesk_webhook_${reason}`, { status, headers, body: '' });
      };
      let saved = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('invalid_registration', 500);
      let { request } = ctx.input;
      if (request.method !== 'POST')
        return reject('method_not_allowed', 405, { Allow: 'POST' });
      let signature = request.headers.get('x-zendesk-webhook-signature');
      let timestamp = request.headers.get('x-zendesk-webhook-signature-timestamp');
      if (
        !signature ||
        !/^[A-Za-z0-9+/]{43}=$/.test(signature) ||
        !timestamp ||
        !z.iso.datetime().safeParse(timestamp).success
      ) {
        return reject('signature_invalid', 401);
      }
      if (Math.abs(Date.now() - Date.parse(timestamp)) > 300_000) {
        return reject('stale_signature', 401);
      }
      let body = new Uint8Array(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: saved.data.signingSecret,
          signature,
          payload: Buffer.concat([Buffer.from(timestamp), body]),
          digest: 'base64'
        })
      )
        return reject('signature_invalid', 401);
      if (request.headers.get('x-zendesk-webhook-id') !== saved.data.webhookId) {
        return reject('wrong_webhook', 403);
      }
      let json: unknown;
      try {
        json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
      } catch {
        return reject('invalid_json', 400);
      }
      let parsed = envelope.safeParse(json);
      if (!parsed.success) return reject('invalid_payload', 400);
      if (request.headers.get('x-zendesk-account-id') !== String(parsed.data.account_id)) {
        return reject('wrong_account', 403);
      }
      if (!supported.has(parsed.data.type)) return reject('unsupported_event', 200);
      let validated = ticketEvent.safeParse(parsed.data);
      if (!validated.success) return reject('invalid_payload', 400);
      return {
        events: [
          {
            payload: validated.data,
            idempotencyKey: eventId(parsed.data),
            // Automatic groups are routed by target subscription.
            matchers: []
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  // Automatic groups are routed by target subscription.
  .routingMatchers(async () => [])
  .build();

let baseOutput = z.object({
  accountId: z.string(),
  ticketId: z.string(),
  occurredAt: z.string(),
  subject: z.string().nullish(),
  status: z.string().nullish(),
  priority: z.string().nullish(),
  requesterId: z.string().nullish(),
  assigneeId: z.string().nullish(),
  organizationId: z.string().nullish(),
  groupId: z.string().nullish()
});
let asString = (value: string | number | null | undefined) =>
  value == null ? value : String(value);
let base = ({ account_id, detail, time }: z.infer<typeof ticket>) => ({
  accountId: String(account_id),
  ticketId: String(detail.id),
  occurredAt: time,
  subject: detail.subject,
  status: detail.status,
  priority: detail.priority,
  requesterId: asString(detail.requester_id),
  assigneeId: asString(detail.assignee_id),
  organizationId: asString(detail.organization_id),
  groupId: asString(detail.group_id)
});

export let ticketCreated = SlateTrigger.create(spec, {
  key: 'ticket_created',
  name: 'Ticket Created',
  description: 'A new Zendesk ticket is created.'
})
  .authMethods(triggerAuthMethods)
  .scopes(triggerScopes)
  .triggerGroup(zendeskTicketEvents)
  .input(created)
  .output(baseOutput)
  .eventAttributes(['ticketId', 'status', 'assigneeId', 'organizationId', 'groupId'])
  .matches(payload => created.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'ticket.created',
    id: eventId(input),
    output: base(input)
  }))
  .build();

export let ticketStatusChanged = SlateTrigger.create(spec, {
  key: 'ticket_status_changed',
  name: 'Ticket Status Changed',
  description: 'A Zendesk ticket moves from one status to another.'
})
  .authMethods(triggerAuthMethods)
  .scopes(triggerScopes)
  .triggerGroup(zendeskTicketEvents)
  .input(statusChanged)
  .output(baseOutput.extend({ previousStatus: z.string(), currentStatus: z.string() }))
  .eventAttributes(['ticketId', 'previousStatus', 'currentStatus', 'assigneeId', 'groupId'])
  .matches(payload => statusChanged.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'ticket.status_changed',
    id: eventId(input),
    output: {
      ...base(input),
      previousStatus: input.event.previous,
      currentStatus: input.event.current
    }
  }))
  .build();

export let ticketCommentAdded = SlateTrigger.create(spec, {
  key: 'ticket_comment_added',
  name: 'Ticket Comment Added',
  description: 'A public reply or internal note is added to a Zendesk ticket.'
})
  .authMethods(triggerAuthMethods)
  .scopes(triggerScopes)
  .triggerGroup(zendeskTicketEvents)
  .input(commentAdded)
  .output(
    baseOutput.extend({
      commentId: z.string(),
      authorId: z.string(),
      body: z.string(),
      isPublic: z.boolean()
    })
  )
  .eventAttributes(['ticketId', 'commentId', 'authorId', 'isPublic'])
  .matches(payload => commentAdded.safeParse(payload).success)
  .map(async ({ input }) => {
    let comment = input.event.comment;
    return {
      type: 'ticket.comment_added',
      id: eventId(input),
      output: {
        ...base(input),
        commentId: String(comment.id),
        authorId: String(comment.author.id),
        body: comment.body,
        isPublic: comment.is_public
      }
    };
  })
  .build();
