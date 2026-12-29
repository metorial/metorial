import {
  assertNewPageToken,
  createApiServiceError,
  getUpstreamErrorStatus,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { SuperchatClient } from '../lib/client';
import { spec } from '../spec';

const families = {
  message_events: [
    'message_inbound',
    'message_outbound',
    'message_failed',
    'message_outbound_delivered',
    'message_outbound_read',
    'message_inbound_reaction'
  ],
  contact_events: ['contact_created', 'contact_updated', 'contact_deleted'],
  conversation_events: [
    'conversation_opened',
    'conversation_done',
    'conversation_snoozed',
    'conversation_deleted',
    'conversation_assignments_changed',
    'conversation_labels_changed'
  ],
  note_events: ['note_created'],
  channel_events: ['channel_unauthorized'],
  template_events: ['template_status_changed'],
  ai_call_events: ['ai_call_completed']
} as const;
export const superchatEventTypes = Object.values(families).flat();
const eventSchema = z.looseObject({
  event: z.string().min(1),
  id: z.string().min(1),
  timestamp: z.iso.datetime({ offset: true }).optional()
});
const eventResource = z.object({ id: z.string().min(1) });
const aiCallResource = z.looseObject({
  ended_at: z.iso.datetime({ offset: true }).optional()
});
const hasEventResource = (event: z.output<typeof eventSchema>) => {
  if (event.event === 'ai_call_completed')
    return aiCallResource.safeParse(event.ai_call).success;
  const field = event.event.split('_', 1)[0];
  return field !== undefined && eventResource.safeParse(event[field]).success;
};
const workspaceSchema = z.object({ id: z.string().uuid(), name: z.string().min(1) });
const targetSchema = z.object({ workspaceId: z.string().uuid() });
const hookId = z.string().regex(/^wh_[A-Za-z0-9]+$/);
const httpsUrl = z.url({ protocol: /^https$/ }).refine(value => {
  const url = new URL(value);
  return !url.username && !url.password && !url.hash;
});
const registrationSchema = targetSchema.extend({
  hookId,
  url: httpsUrl,
  secret: z.string().min(1)
});
const subscriptionSchema = z.object({
  id: hookId,
  target_url: httpsUrl,
  secret: z.string().min(1),
  delivery: z.object({ status: z.literal('active') }),
  events: z.array(z.object({ type: z.string(), filters: z.array(z.unknown()).max(0) }))
});
const listSchema = z.object({
  results: z.array(z.object({ id: hookId })),
  pagination: z.object({ next_cursor: z.string().min(1).nullable() })
});
const getWorkspace = async (client: SuperchatClient) => {
  const workspace = workspaceSchema.safeParse(await client.getWebhookWorkspace());
  if (!workspace.success)
    throw createApiServiceError('Superchat did not return a workspace identity.');
  return workspace.data;
};

const removeWebhook = async (client: SuperchatClient, id: string) => {
  try {
    await client.deleteWebhook(id);
    return;
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;
    const seen = new Set<string>();
    let after: string | undefined;
    for (let page = 0; page < 10; page++) {
      const result = listSchema.safeParse(await client.listWebhooks({ after, limit: 100 }));
      if (!result.success || result.data.results.some(hook => hook.id === id)) throw error;
      const next = result.data.pagination.next_cursor;
      if (next === null) return;
      assertNewPageToken(seen, next, () => error);
      after = next;
    }
    throw error;
  }
};

export const workspaceEvents = triggerGroup(spec, {
  key: 'workspace_events',
  name: 'Superchat Workspace Events',
  description:
    'Messages, conversations, contacts, notes, channels, templates, and completed AI calls.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken != null) {
          throw createApiServiceError('Superchat has one webhook target per connection.');
        }
        const client = new SuperchatClient(ctx.auth);
        const workspace = await getWorkspace(client);
        // Confirm access to the webhook API without scanning existing subscriptions.
        try {
          await client.listWebhooks({ limit: 1 });
        } catch (error) {
          if ([403, 404].includes(getUpstreamErrorStatus(error) ?? 0)) {
            return { targets: [], nextPageToken: null };
          }
          throw error;
        }
        const target = { workspaceId: workspace.id };
        return {
          targets: [
            {
              webhookTargetIdentifier: workspace.id,
              name: workspace.name,
              metadata: target,
              webhookTargetPayload: target,
              targetOwnership: 'multi_user'
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const client = new SuperchatClient(ctx.auth);
        const target = targetSchema.safeParse(ctx.input.webhookTargetPayload);
        const url = httpsUrl.safeParse(ctx.input.webhookUrl);
        const workspace = await getWorkspace(client);
        if (
          !target.success ||
          target.data.workspaceId !== workspace.id ||
          ctx.input.webhookTargetIdentifier !== workspace.id ||
          !url.success
        ) {
          throw createApiServiceError(
            'Select the connected Superchat workspace and an HTTPS webhook URL.'
          );
        }
        const raw = await client.createWebhook(
          url.data,
          superchatEventTypes.map(type => ({ type }))
        );
        const id = hookId.safeParse(raw?.id);
        const subscription = subscriptionSchema.safeParse(raw);
        if (
          !subscription.success ||
          subscription.data.target_url !== url.data ||
          subscription.data.events.length !== superchatEventTypes.length ||
          !superchatEventTypes.every(type =>
            subscription.data.events.some(event => event.type === type)
          )
        ) {
          if (id.success) await removeWebhook(client, id.data);
          throw createApiServiceError(
            'Superchat did not return the requested active webhook subscription.'
          );
        }
        return {
          webhookRegistrationIdentifier: subscription.data.id,
          webhookRegistrationPayload: {
            workspaceId: workspace.id,
            hookId: subscription.data.id,
            url: url.data,
            secret: subscription.data.secret
          }
        };
      },
      webhookUnregister: async ctx => {
        const saved = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
        if (!saved.success)
          throw createApiServiceError('The saved Superchat webhook is invalid.');
        const client = new SuperchatClient(ctx.auth);
        if ((await getWorkspace(client)).id !== saved.data.workspaceId) {
          throw createApiServiceError(
            'The Superchat connection belongs to another workspace.'
          );
        }
        await removeWebhook(client, saved.data.hookId);
      }
    },
    process: async ctx => {
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `superchat_webhook_${reason}`;
        ctx.warn({ message: 'Superchat delivery ignored.', reason: code });
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('invalid_registration', 500);
      const request = ctx.input.request;
      if (request.method !== 'POST') return reject('invalid_method', 405, { Allow: 'POST' });
      const signature = request.headers.get('x-superchat-signature');
      if (!signature?.startsWith('v0=')) return reject('invalid_signature', 401);
      const body = new Uint8Array(await request.arrayBuffer());
      // Superchat signs each delivery with a secret unique to the saved subscription.
      // It does not send its subscription or workspace ID in the payload.
      if (
        !signature
          .slice(3)
          .split(',')
          .some(
            candidate =>
              /^[a-f0-9]{64}$/.test(candidate) &&
              verifyHmacSignature({
                secret: saved.data.secret,
                payload: body,
                signature: candidate,
                digest: 'hex'
              })
          )
      )
        return reject('invalid_signature', 401);
      let payload: unknown;
      try {
        payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
      } catch {
        return reject('invalid_json', 400);
      }
      const event = eventSchema.safeParse(payload);
      if (!event.success) return reject('invalid_envelope', 400);
      if (!(superchatEventTypes as readonly string[]).includes(event.data.event)) {
        return reject('unsupported_event', 200);
      }
      if (!hasEventResource(event.data)) return reject('invalid_envelope', 400);
      if (event.data.timestamp) {
        const age = Date.now() - Date.parse(event.data.timestamp);
        if (age > 86_400_000 || age < -300_000) return reject('stale_timestamp', 401);
      }
      return {
        events: [{ payload: event.data, matchers: [], idempotencyKey: event.data.id }],
        response: { status: 200, body: '' }
      };
    }
  })
  // Automatic targets route through the workspace subscription.
  .routingMatchers(async () => [])
  .build();

const outputSchema = z.object({
  eventId: z.string(),
  event: z.string(),
  occurredAt: z.string().optional(),
  messageId: z.string().optional(),
  conversationId: z.string().optional(),
  contactId: z.string().optional(),
  channelId: z.string().optional(),
  noteId: z.string().optional(),
  templateId: z.string().optional(),
  payload: eventSchema
});
const referenceSchema = z.object({
  id: z.string().optional(),
  conversation_id: z.string().nullish(),
  conversation: eventResource.nullish(),
  channel: eventResource.nullish()
});
const reference = (value: unknown) => referenceSchema.safeParse(value).data;
// Delivery, read and reaction events omit some of these fields.
const messageReference = referenceSchema.extend({
  direction: z.unknown().optional(),
  from: z.unknown().optional(),
  to: z.unknown().optional()
});
const party = z.object({
  id: z.string().optional(),
  channel_id: z.string().optional()
});
const outboundRecipients = z.array(z.object({ contact_id: z.string().nullish() }));
export const superchatTriggers = (Object.keys(families) as (keyof typeof families)[]).map(
  key => {
    const types: readonly string[] = families[key];
    const name = key
      .split('_')
      .map(word => `${word[0]?.toUpperCase()}${word.slice(1)}`)
      .join(' ');
    return SlateTrigger.create(spec, {
      key,
      name,
      description: `Receives ${types.join(', ')}.`
    })
      .triggerGroup(workspaceEvents)
      .input(eventSchema)
      .output(outputSchema)
      .eventAttributes(['event', 'messageId', 'conversationId', 'contactId', 'channelId'])
      .matches(payload => {
        const event = eventSchema.safeParse(payload);
        return (
          event.success && types.includes(event.data.event) && hasEventResource(event.data)
        );
      })
      .map(async ({ input }) => {
        const message = messageReference.safeParse(input.message).data;
        const sender = party.safeParse(message?.from).data;
        const recipient = party.safeParse(message?.to).data;
        const inbound =
          message?.direction === 'inbound' ||
          input.event === 'message_inbound' ||
          input.event === 'message_inbound_reaction';
        const contacts = new Set(
          outboundRecipients
            .safeParse(message?.to)
            .data?.flatMap(row => (row.contact_id ? [row.contact_id] : []))
        );
        const note = reference(input.note);
        const conversation = reference(input.conversation);
        return {
          type: `superchat.${input.event}`,
          id: input.id,
          output: {
            eventId: input.id,
            event: input.event,
            occurredAt:
              input.timestamp ?? aiCallResource.safeParse(input.ai_call).data?.ended_at,
            messageId: message?.id,
            conversationId:
              conversation?.id ??
              message?.conversation?.id ??
              message?.conversation_id ??
              note?.conversation?.id ??
              note?.conversation_id ??
              undefined,
            contactId:
              reference(input.contact)?.id ??
              (inbound ? sender?.id : contacts.size === 1 ? [...contacts][0] : undefined),
            channelId:
              reference(input.channel)?.id ??
              conversation?.channel?.id ??
              (inbound ? recipient?.channel_id : sender?.channel_id),
            noteId: note?.id,
            templateId: reference(input.template)?.id,
            payload: input
          }
        };
      })
      .build();
  }
);
