import { SlateTrigger, skipWebhook, timingSafeStringEqual, triggerGroup } from 'slates';
import { z } from 'zod';
import { DriftClient } from '../lib/client';
import { driftServiceError } from '../lib/errors';
import { spec } from '../spec';
import { parseDriftWebhookJson } from './webhook-json';

const idString = z
  .string()
  .regex(/^[1-9]\d{0,18}$/)
  .refine(
    value => value.length < 19 || value <= '9223372036854775807',
    'Expected a positive signed 64-bit identifier'
  );
const secret = z.string().min(1).max(512);
const config = z.object({
  orgId: idString.describe('Drift organization ID shown in the connected token details'),
  verificationToken: secret.describe('Verification Token from Drift App Credentials')
});
const identity = (orgId: string) => ({ orgId });
const envelope = z.object({ orgId: idString, token: secret.optional(), type: z.string() });
const kind = z.enum(['new_conversation', 'new_message']);
const common = z.object({
  orgId: idString,
  resourceId: idString,
  createdAt: z.number().int()
});
const event = z.discriminatedUnion('type', [
  common.extend({
    type: z.literal('new_conversation'),
    contactId: idString.optional(),
    inboxId: idString.optional()
  }),
  common.extend({
    type: z.literal('new_message'),
    conversationId: idString,
    messageType: z.string()
  })
]);
const eventId = (e: z.infer<typeof event>) => `${e.orgId}:${e.type}:${e.resourceId}`;
const resource = z.object({
  id: idString,
  orgId: idString.optional(),
  createdAt: z.number().int().nonnegative()
});
const message = resource.extend({ conversationId: idString, type: z.string().min(1) });
const conversation = resource.extend({
  contactId: idString.optional(),
  inboxId: idString.optional()
});

// https://devdocs.drift.com/docs/webhook-events-1
export const conversationEvents = triggerGroup(spec, {
  key: 'conversation_events',
  name: 'Conversation Events',
  eventSchema: event
})
  .webhook({
    manualRegistration: {
      userConfigSchema: config,
      fullConfigSchema: config,
      setup: async ctx => ({
        partialWebhookRegistrationPayload: {},
        webhookSetupDocument: `In your Drift developer app, copy **App Credentials → Verification Token**. Enter the token and the organization ID from **Get Token Info** for your connected Drift account. Complete setup before saving or testing the URL. In the app's **Events** section, select \`new_message\` and/or \`new_conversation\` and set the Request URL to:\n\n${ctx.input.webhookUrl}\n\nThe app must be installed in this organization with \`conversation_read\`. Drift configures one Request URL per app; this registration accepts one organization. Drift does not publish an acknowledgement deadline or retry guarantee for subscription events.`
      }),
      finish: async ctx => {
        const parsed = config.safeParse(ctx.input.userWebhookRegistrationPayload);
        if (!parsed.success)
          throw driftServiceError('Enter your Drift organization ID and Verification Token.');
        return { webhookRegistrationPayload: parsed.data };
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn(`drift_webhook_${reason}`);
        return skipWebhook(`drift_webhook_${reason}`, { status, headers });
      };
      const saved = config.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('invalid_registration', 500);
      if (request.method !== 'POST')
        return reject('method_not_allowed', 405, { Allow: 'POST' });
      // Drift documents a bearer verification token, not a signed body or timestamp.
      if (
        !timingSafeStringEqual(
          saved.data.verificationToken,
          request.headers.get('x-verification-token')
        )
      ) {
        return reject('invalid_token', 401);
      }
      let raw: unknown;
      try {
        raw = parseDriftWebhookJson(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return reject('invalid_json', 400);
      }
      const parsed = envelope.safeParse(raw);
      if (!parsed.success) return reject('invalid_envelope', 400);
      if (
        parsed.data.token !== undefined &&
        !timingSafeStringEqual(saved.data.verificationToken, parsed.data.token)
      ) {
        return reject('invalid_token', 401);
      }
      const { orgId } = parsed.data;
      if (orgId !== saved.data.orgId) return reject('wrong_organization', 403);
      const selected = kind.safeParse(parsed.data.type);
      if (!selected.success) return reject('unsupported_event', 200);
      const details = (raw as { data?: unknown }).data;
      let payload: z.infer<typeof event>;
      if (selected.data === 'new_message') {
        const result = message.safeParse(details);
        if (!result.success) return reject('invalid_message', 400);
        const d = result.data;
        if (d.orgId !== undefined && d.orgId !== orgId)
          return reject('wrong_organization', 403);
        payload = {
          orgId,
          type: selected.data,
          resourceId: d.id,
          createdAt: d.createdAt,
          conversationId: d.conversationId,
          messageType: d.type
        };
      } else {
        const result = conversation.safeParse(details);
        if (!result.success) return reject('invalid_conversation', 400);
        const d = result.data;
        if (d.orgId !== undefined && d.orgId !== orgId)
          return reject('wrong_organization', 403);
        payload = {
          orgId,
          type: selected.data,
          resourceId: d.id,
          createdAt: d.createdAt,
          contactId: d.contactId,
          inboxId: d.inboxId
        };
      }
      return {
        events: [{ payload, idempotencyKey: eventId(payload), matchers: [identity(orgId)] }],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async ctx => {
    const info = await new DriftClient(ctx.auth.token).getTokenInfo(ctx.auth.token);
    const orgId =
      typeof info?.authenticated_userid === 'string'
        ? /^orgId:([1-9]\d{0,19})$/.exec(info.authenticated_userid)?.[1]
        : undefined;
    if (!orgId || (ctx.auth.orgId && ctx.auth.orgId !== orgId)) {
      throw driftServiceError('Could not verify the connected Drift organization.');
    }
    if (
      typeof info?.scope !== 'string' ||
      !info.scope.split(/\s+/).includes('conversation_read')
    ) {
      throw driftServiceError('Receiving Drift events requires the conversation_read scope.');
    }
    return [identity(orgId)];
  })
  .build();

const output = z.object({
  orgId: idString,
  conversationId: idString,
  messageId: idString.optional(),
  messageType: z.string().optional(),
  contactId: idString.optional(),
  inboxId: idString.optional(),
  createdAt: z.number()
});

export const conversationTriggers = (
  [
    ['new_conversation', 'New Conversation', 'conversation.created'],
    ['new_message', 'New Message', 'message.created']
  ] as const
).map(([key, name, type]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(conversationEvents)
    .input(event)
    .output(output)
    .eventAttributes(['orgId', 'conversationId', 'messageType', 'inboxId'])
    .matches(payload => {
      const parsed = event.safeParse(payload);
      return parsed.success && parsed.data.type === key;
    })
    .map(async ({ input }) => ({
      type,
      id: eventId(input),
      output: {
        orgId: input.orgId,
        createdAt: input.createdAt,
        ...(input.type === 'new_message'
          ? {
              conversationId: input.conversationId,
              messageId: input.resourceId,
              messageType: input.messageType
            }
          : {
              conversationId: input.resourceId,
              contactId: input.contactId,
              inboxId: input.inboxId
            })
      }
    }))
    .build()
);
