import { SlateTrigger, skipWebhook, triggerGroup, verifyHmacSignature } from 'slates';
import { z } from 'zod';
import { spec } from '../spec';
import { listTargets, registerHook, registrationSchema, unregisterHook } from './registration';

const families = {
  conversation_changed: [
    'conversation.created',
    'conversation.updated',
    'conversation.closed',
    'conversation.reopened',
    'conversation.assigned',
    'conversation.deleted'
  ],
  message_created: ['message.created'],
  workflow_changed: ['workflow.step.presented', 'workflow.completed'],
  contact_updated: ['contact.updated']
};
const subscribedEvents = Object.values(families).flat();
const eventSchema = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  apiVersion: z.string().min(1),
  createdAt: z.iso.datetime({ offset: true }),
  projectId: z.string().min(1),
  sequence: z.number().int().nonnegative().nullable(),
  data: z.record(z.string(), z.unknown())
});
const outputSchema = eventSchema.omit({ id: true }).extend({
  eventId: eventSchema.shape.id,
  conversationId: z.string().optional(),
  messageId: z.string().optional()
});
// Contact sessions carry widget sign-in data and app-supplied tokens.
const privateKeys = new Set(['gleapHash', 'authTokens', 'secretShareToken']);
const withoutPrivateKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(withoutPrivateKeys);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !privateKeys.has(key))
      .map(([key, item]) => [key, withoutPrivateKeys(item)])
  );
};
const resource = z.object({ id: z.string().min(1) });
const getResourceId = (value: unknown) => resource.safeParse(value).data?.id;

export const gleapEvents = triggerGroup(spec, {
  key: 'conversation_events',
  name: 'Conversation Events',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: ctx => listTargets(ctx.auth, ctx.input.pageToken),
      webhookRegister: ctx => registerHook(ctx.auth, ctx.input, subscribedEvents),
      webhookUnregister: ctx => unregisterHook(ctx.auth, ctx.input.webhookRegistrationPayload)
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `gleap_webhook_${reason}`;
        if (status === 200)
          ctx.info({ message: 'Ignored Gleap webhook delivery.', reason: code });
        else ctx.warn({ message: 'Rejected Gleap webhook delivery.', reason: code });
        return skipWebhook(code, { status, body: '', headers });
      };
      const saved = registrationSchema.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_not_allowed', 405, { Allow: 'POST' });
      const parts = request.headers
        .get('gleap-signature')
        ?.split(',')
        .map(part => part.trim());
      const ts = parts?.map(part => /^t=([1-9]\d*)$/.exec(part)?.[1]).find(Boolean);
      const signature = parts
        ?.map(part => /^v1=([a-f0-9]{64})$/.exec(part)?.[1])
        .find(Boolean);
      if (parts?.length !== 2 || !ts || !signature || !Number.isSafeInteger(Number(ts))) {
        return skip('signature_invalid', 401);
      }
      if (Math.abs(Math.floor(Date.now() / 1000) - Number(ts)) > 300) {
        return skip('signature_stale', 401);
      }

      const rawBody = Buffer.from(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: saved.data.signingSecret,
          payload: Buffer.concat([Buffer.from(`${ts}.`), rawBody]),
          signature,
          digest: 'hex'
        })
      ) {
        return skip('signature_invalid', 401);
      }
      let payload: unknown;
      try {
        payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(rawBody));
      } catch {
        return skip('body_invalid', 400);
      }
      const event = eventSchema.safeParse(payload);
      if (!event.success) return skip('envelope_invalid', 400);
      // Gleap exposes no hook ID on deliveries. The per-hook secret and signed project ID bind it.
      if (event.data.projectId !== saved.data.projectId) return skip('project_mismatch', 403);
      if (
        request.headers.get('gleap-event') !== event.data.type ||
        !request.headers.get('gleap-delivery-id')?.trim()
      ) {
        return skip('headers_invalid', 400);
      }
      if (!subscribedEvents.includes(event.data.type)) return skip('event_unsupported', 200);
      return {
        events: [
          {
            payload: { ...event.data, data: withoutPrivateKeys(event.data.data) },
            matchers: [],
            idempotencyKey: event.data.id
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  // Automatic webhooks route by target subscription.
  .routingMatchers(async () => [])
  .build();

const familyTrigger = (key: keyof typeof families, name: string, description: string) =>
  SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(gleapEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['projectId', 'type', 'conversationId', 'messageId'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return event.success && families[key].includes(event.data.type);
    })
    .map(async ({ input: { id, ...event } }) => ({
      type: event.type,
      id,
      output: {
        ...event,
        eventId: id,
        conversationId: getResourceId(event.data.conversation),
        messageId: getResourceId(event.data.message)
      }
    }))
    .build();

export const conversationChanged = familyTrigger(
  'conversation_changed',
  'Conversation Changed',
  'Runs when a conversation is created, updated, closed, reopened, assigned, or deleted.'
);
export const messageCreated = familyTrigger(
  'message_created',
  'Message Created',
  'Runs when a customer-visible message is posted in a Gleap conversation.'
);
export const workflowChanged = familyTrigger(
  'workflow_changed',
  'Workflow Changed',
  'Runs when a conversation workflow presents a step or completes.'
);
export const contactUpdated = familyTrigger(
  'contact_updated',
  'Contact Updated',
  'Runs when contact identity fields change.'
);
