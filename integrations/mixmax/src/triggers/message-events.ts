import { randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const events = ['message:sent', 'message:received'] as const;
const id = z.string().regex(/^[A-Za-z0-9_-]+$/);
const objectId = z.string().regex(/^[a-f0-9]{24}$/i);
const target = z.object({ userId: id, eventName: z.enum(events) });
const signature = /^[A-Za-z0-9+/]{43}=$/;
const secretSchema = z.string().regex(/^whsec_[A-Za-z0-9+/]{43}=$/);
const registered = target.extend({ ruleId: objectId, signingSecret: secretSchema });
const ruleIdentity = z.object({ _id: objectId });
const rule = ruleIdentity.extend({
  isPaused: z.boolean(),
  trigger: z.object({ type: z.literal('event'), eventName: z.enum(events) })
});
const actionConfig = z.object({
  _id: objectId,
  type: z.literal('postToWebhook'),
  webhookUrl: z.string(),
  isPaused: z.boolean().optional()
});
const action = actionConfig.extend({ signingSecret: secretSchema });
const activeRule = rule.extend({
  isPaused: z.literal(false),
  actions: z.tuple([actionConfig.extend({ signingSecretLastFour: z.string().length(4) })])
});
const envelope = z.object({ eventName: z.string().min(1), userId: id });
const address = z.object({ email: z.string(), name: z.string().optional() });
const eventSchema = envelope
  .extend({
    eventName: z.enum(events),
    id: z.string().min(1),
    threadId: z.string().min(1),
    sent: z.number().int().nonnegative().max(8_640_000_000_000_000),
    from: address.optional(),
    to: z.array(address).optional(),
    subject: z.string().optional()
  })
  .passthrough();
type Target = z.infer<typeof target>;
type Event = z.infer<typeof eventSchema>;
const targetId = (value: Target) => `${value.userId}:${value.eventName}`;
const eventId = (value: Event) => JSON.stringify([value.userId, value.eventName, value.id]);
const targetName = (event: Target['eventName']) =>
  event === 'message:sent' ? 'Message Sent' : 'Message Received';

export const messageEvents = triggerGroup(spec, {
  key: 'message_events',
  name: 'Message Events',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken != null)
          throw createApiServiceError('Invalid Mixmax page token.');
        const client = new Client(ctx.auth);
        let user: Awaited<ReturnType<Client['getCurrentUser']>>;
        try {
          user = await client.getCurrentUser();
          await client.listRules({ limit: 1 });
        } catch (error) {
          if ([403, 404].includes(getUpstreamErrorStatus(error) ?? 0))
            return { targets: [], nextPageToken: null };
          throw error;
        }
        return {
          targets: events.map(eventName => {
            const value = { userId: user._id, eventName };
            return {
              webhookTargetIdentifier: targetId(value),
              webhookTargetPayload: value,
              targetOwnership: 'single_user' as const,
              metadata: { eventName },
              name: targetName(eventName)
            };
          }),
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const value = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Mixmax rule target.'
        );
        const client = new Client(ctx.auth);
        if (
          ctx.input.webhookTargetIdentifier !== targetId(value) ||
          (await client.getCurrentUser())._id !== value.userId
        )
          throw createApiServiceError(
            'The Mixmax rule target does not match the connected user.'
          );
        const url = z.url({ protocol: /^https$/ }).safeParse(ctx.input.webhookUrl);
        if (!url.success || new URL(url.data).username || new URL(url.data).password)
          throw createApiServiceError(
            'Mixmax needs an HTTPS webhook URL without URL credentials.'
          );
        const rawRule = await client.createPausedMessageRule(value.eventName);
        const { _id: ruleId } = parseWithServiceError(
          ruleIdentity,
          rawRule,
          'Mixmax did not return the new rule ID.'
        );
        try {
          const created = rule.safeParse(rawRule);
          if (
            !created.success ||
            !created.data.isPaused ||
            created.data.trigger.eventName !== value.eventName
          )
            throw createApiServiceError('Mixmax returned a different rule configuration.');
          const requestedSecret = `whsec_${randomBytes(32).toString('base64')}`;
          const createdAction = parseWithServiceError(
            action,
            await client.addMessageWebhook(ruleId, url.data, requestedSecret),
            'Mixmax did not return a valid signed webhook action.'
          );
          if (createdAction.webhookUrl !== url.data || createdAction.isPaused === true)
            throw createApiServiceError(
              'Mixmax returned a different webhook action configuration.'
            );
          const enabled = activeRule.safeParse(
            await client.updateRule(ruleId, { enabled: true })
          );
          if (
            !enabled.success ||
            enabled.data._id !== ruleId ||
            enabled.data.trigger.eventName !== value.eventName ||
            enabled.data.actions[0]._id !== createdAction._id ||
            enabled.data.actions[0].webhookUrl !== url.data ||
            enabled.data.actions[0].isPaused === true
          )
            throw createApiServiceError(
              'Mixmax did not confirm the requested rule was enabled.'
            );
          return {
            webhookRegistrationIdentifier: ruleId,
            webhookRegistrationPayload: {
              ...value,
              ruleId,
              signingSecret: createdAction.signingSecret
            }
          };
        } catch (error) {
          await client.deleteMessageRule(ruleId);
          throw error;
        }
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registered,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Mixmax webhook.'
        );
        const client = new Client(ctx.auth);
        if ((await client.getCurrentUser())._id !== saved.userId)
          throw createApiServiceError('The Mixmax rule belongs to a different user.');
        // The API documents 204 for both successful deletion and deletion of an already deleted rule.
        await client.deleteMessageRule(saved.ruleId);
      }
    },
    process: async ctx => {
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn(`mixmax_webhook_${reason}`);
        return skipWebhook(`mixmax_webhook_${reason}`, { status, headers, body: '' });
      };
      const saved = registered.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      const request = ctx.input.request;
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const deliveryId = request.headers.get('x-mixmax-webhook-id');
      const timestamp = request.headers.get('x-mixmax-timestamp');
      const signed = request.headers.get('x-mixmax-signature');
      if (
        !deliveryId ||
        !z.uuid().safeParse(deliveryId).success ||
        !timestamp ||
        !/^\d{1,12}$/.test(timestamp) ||
        !signed?.startsWith('v1,') ||
        !signature.test(signed.slice(3))
      )
        return skip('signature_invalid', 401);
      if (Math.abs(Date.now() - Number(timestamp) * 1000) > 300_000)
        return skip('timestamp_outside_window', 401);
      const bytes = Buffer.from(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: Buffer.from(saved.data.signingSecret.slice(6), 'base64'),
          payload: Buffer.concat([Buffer.from(`${deliveryId}.${timestamp}.`), bytes]),
          signature: signed,
          digest: 'base64',
          prefix: 'v1,'
        })
      )
        return skip('signature_invalid', 401);
      let raw: unknown;
      try {
        raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      } catch {
        return skip('json_invalid', 400);
      }
      const identity = envelope.safeParse(raw);
      if (!identity.success) return skip('envelope_invalid', 400);
      if (identity.data.userId !== saved.data.userId) return skip('user_mismatch', 403);
      if (!target.shape.eventName.safeParse(identity.data.eventName).success)
        return skip('event_unsupported', 200);
      if (identity.data.eventName !== saved.data.eventName) return skip('event_mismatch', 403);
      const event = eventSchema.safeParse(raw);
      if (!event.success) return skip('event_invalid', 400);
      // Mixmax signs each retry with a fresh attempt ID. Deduplicate the message, not the attempt.
      return {
        events: [{ payload: event.data, matchers: [], idempotencyKey: eventId(event.data) }],
        response: { status: 200, body: '' }
      };
    }
  })
  // Automatic webhook delivery is routed through the user/event target subscription.
  .routingMatchers(async () => [])
  .build();

const outputSchema = z.object({
  messageId: z.string(),
  threadId: z.string(),
  userId: z.string(),
  sentAt: z.string(),
  subject: z.string().nullable(),
  from: address.nullable(),
  to: z.array(address),
  payload: eventSchema
});
export const messageTriggers = events.map(eventName =>
  SlateTrigger.create(spec, { key: eventName.replace(':', '_'), name: targetName(eventName) })
    .triggerGroup(messageEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['messageId', 'threadId', 'userId'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return event.success && event.data.eventName === eventName;
    })
    .map(async ({ input }) => ({
      type: input.eventName.replace(':', '.'),
      id: eventId(input),
      output: {
        messageId: input.id,
        threadId: input.threadId,
        userId: input.userId,
        sentAt: new Date(input.sent).toISOString(),
        subject: input.subject ?? null,
        from: input.from ?? null,
        to: input.to ?? [],
        payload: input
      }
    }))
    .build()
);
