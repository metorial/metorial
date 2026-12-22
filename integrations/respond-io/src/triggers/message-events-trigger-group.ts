import {
  assertNewPageToken,
  createApiServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const numericId = z.number().int().positive();
const channelId = z
  .string()
  .regex(/^[1-9]\d*$/)
  .refine(value => Number.isSafeInteger(Number(value)));
const registration = z.object({
  signingKey: z.string().trim().min(1).max(1024).meta({
    title: 'Webhook signing key',
    description:
      'The signing key from Respond.io Workspace Settings → Integrations → Webhooks.'
  }),
  channelId: channelId.meta({
    title: 'Channel ID',
    description:
      'The Respond.io channel to receive events for. Find it with List Workspace Resources → Channels.'
  })
});
const eventType = z.enum(['message.received', 'message.sent']);
const envelope = z.object({ event_type: z.string().min(1), event_id: z.string().min(1) });
const incoming = envelope.extend({
  event_type: eventType,
  channel: z.object({ id: numericId }),
  contact: z.object({ id: numericId }),
  message: z.looseObject({
    messageId: numericId,
    timestamp: z.number().nonnegative().optional(),
    message: z.looseObject({ type: z.string().min(1) })
  })
});
const eventSchema = z.object({
  eventType,
  eventId: z.string().min(1),
  channelId,
  contactId: z.string().min(1),
  messageId: z.string().min(1),
  messageType: z.string().min(1),
  message: incoming.shape.message
});
const channelMatcher = (channelId: string) => ({ channelId });
const channels = z.array(z.object({ id: numericId }));
const pagination = z.object({ next: z.string().nullish() }).optional();
const channelPage = z.union([
  z.object({ items: channels, pagination }),
  z.object({ channels, pagination })
]);

export const messageEvents = triggerGroup(spec, {
  key: 'message_events',
  name: 'Message Events',
  description: 'Receives incoming and outgoing messages on a configured Respond.io channel.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registration,
      fullConfigSchema: registration,
      setup: async ctx => ({
        partialWebhookRegistrationPayload: {},
        webhookSetupDocument: [
          '1. In Respond.io (Advanced or above), open **Workspace Settings → Integrations → Webhooks** and connect the integration if needed. Create or copy the webhook signing key. Do not enter your Developer API token as the signing key.',
          '2. Use **List Workspace Resources → Channels** on your connected workspace to find the channel ID. Save that ID and the signing key here before saving or testing the URL in Respond.io. The URL rejects requests until setup is complete.',
          `3. In Respond.io, use **Add Webhook** and paste \`${ctx.input.webhookUrl}\`. Select **New Incoming Message** or **New Outgoing Message**. If the UI accepts one event per entry, add another entry at the same URL for the other event. Events from other channels are ignored.`,
          '4. To stop deliveries, disable or delete the entries in Respond.io. If you rotate the signing key, update the registration with the new key.'
        ].join('\n')
      }),
      finish: async ctx => {
        const saved = registration.safeParse({
          ...ctx.input.partialWebhookRegistrationPayload,
          ...ctx.input.userWebhookRegistrationPayload
        });
        if (!saved.success)
          throw createApiServiceError(
            'Provide the Respond.io webhook signing key and a numeric channel ID.'
          );
        return { webhookRegistrationPayload: saved.data };
      }
    },
    async process(ctx) {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `respond_io_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      let raw: Uint8Array;
      try {
        raw = new Uint8Array(await request.arrayBuffer());
      } catch {
        return skip('body_unreadable', 400);
      }
      const signature = request.headers.get('x-webhook-signature');
      if (!signature) return skip('signature_missing', 401);
      // The provider signs the JSON body and does not send a signed delivery timestamp.
      if (
        !/^[A-Za-z0-9+/]{43}=$/.test(signature) ||
        !verifyHmacSignature({
          secret: saved.data.signingKey,
          payload: raw,
          signature,
          digest: 'base64'
        })
      )
        return skip('signature_invalid', 401);
      let json: unknown;
      try {
        json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('json_invalid', 400);
      }
      const metadata = envelope.safeParse(json);
      if (!metadata.success) return skip('envelope_invalid', 400);
      if (!eventType.safeParse(metadata.data.event_type).success)
        return skip('event_unsupported', 200);
      const event = incoming.safeParse(json);
      if (!event.success) return skip('message_invalid', 400);
      const body = event.data;
      // The documented channel object is the target identity. Sample nested message.channelId values differ.
      const channel = channelMatcher(String(body.channel.id));
      // Webhooks are workspace-wide, and repeated error responses disable them.
      if (channel.channelId !== saved.data.channelId) return skip('channel_mismatch', 200);
      return {
        events: [
          {
            payload: {
              eventType: body.event_type,
              eventId: body.event_id,
              channelId: channel.channelId,
              contactId: String(body.contact.id),
              messageId: String(body.message.messageId),
              messageType: body.message.message.type,
              message: body.message
            },
            matchers: [channel],
            idempotencyKey: body.event_id
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx => {
    if (!ctx.auth?.token) return [];
    const client = new Client(ctx.auth);
    const matches = new Set<string>();
    const seen = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < 10; page++) {
      const value = await client.listChannels(99, cursor);
      const response = value?.data ?? value;
      const list = channels.safeParse(response);
      if (list.success) {
        for (const row of list.data) matches.add(String(row.id));
        return [...matches].map(channelMatcher);
      }
      const parsed = channelPage.safeParse(response);
      if (!parsed.success)
        throw createApiServiceError('Respond.io returned an invalid channel list.');
      for (const row of 'items' in parsed.data ? parsed.data.items : parsed.data.channels)
        matches.add(String(row.id));
      const next = parsed.data.pagination?.next;
      if (!next) return [...matches].map(channelMatcher);
      try {
        cursor =
          new URL(next, 'https://api.respond.io/').searchParams.get('cursorId') ?? undefined;
      } catch {
        throw createApiServiceError('Respond.io returned an invalid channel pagination link.');
      }
      if (!cursor || !/^\d+$/.test(cursor))
        throw createApiServiceError('Respond.io returned an invalid channel cursor.');
      assertNewPageToken(seen, cursor, () =>
        createApiServiceError('Respond.io repeated a channel cursor.')
      );
    }
    throw createApiServiceError('Respond.io channel discovery exceeded ten pages.');
  })
  .build();

export const messageTriggers = eventType.options.map(type =>
  SlateTrigger.create(spec, {
    key: type.replace('.', '_'),
    name: type === 'message.received' ? 'Message Received' : 'Message Sent'
  })
    .triggerGroup(messageEvents)
    .input(eventSchema)
    .output(eventSchema)
    .matches(payload => eventSchema.safeParse(payload).data?.eventType === type)
    .eventAttributes(['channelId', 'contactId', 'messageId', 'messageType'])
    .map(async ({ input }) => ({ type, id: input.eventId, output: input }))
    .build()
);
