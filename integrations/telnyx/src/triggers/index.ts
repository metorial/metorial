import { createPublicKey, verify } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { TelnyxClient } from '../lib/client';
import { spec } from '../spec';

const types = ['message.received', 'message.sent', 'message.finalized'] as const;
const publicKey = z.string().regex(/^[A-Za-z0-9+/]{43}=$/);
const target = z.object({ profileId: z.uuid() });
const webhookUrl = z.url({ protocol: /^https$/ }).refine(url => {
  const parsed = new URL(url);
  return !parsed.username && !parsed.password && !parsed.hash;
});
const registration = target.extend({ publicKey, webhookUrl });
// RCS agents are identified by agent_id, not phone_number:
// https://developers.telnyx.com/public/llms/messaging/rcs-full.txt
const party = z.union([
  z.object({ phone_number: z.string() }).passthrough(),
  z.object({ agent_id: z.string() }).passthrough()
]);
const recipient = z.union([
  z.object({ phone_number: z.string(), status: z.string().nullish() }).passthrough(),
  z.object({ agent_id: z.string(), status: z.string().nullish() }).passthrough()
]);
const address = (value: { phone_number?: unknown; agent_id?: unknown }) =>
  String(value.phone_number ?? value.agent_id);
const envelope = z.object({
  data: z.object({
    id: z.string().min(1),
    event_type: z.string().min(1),
    occurred_at: z.iso.datetime({ offset: true }),
    record_type: z.literal('event'),
    payload: z.record(z.string(), z.unknown())
  })
});
const eventSchema = envelope.shape.data.extend({
  event_type: z.enum(types),
  payload: z
    .object({
      id: z.string().min(1),
      messaging_profile_id: z.uuid(),
      direction: z.enum(['inbound', 'outbound']),
      from: party,
      // Inbound WhatsApp sends one E.164 string instead of an array:
      // https://github.com/team-telnyx/openapi/blob/master/openapi/spec3.json
      to: z.union([z.array(recipient), z.string()])
    })
    .passthrough()
});
const reject = (reason: string, status: number, headers?: Record<string, string>) =>
  skipWebhook(`telnyx_webhook_${reason}`, { status, headers });
const fail = (message: string) =>
  createApiServiceError(message, { reason: 'telnyx_webhook_setup' });
const canSendV2 = (profile: { enabled?: boolean; webhook_api_version?: string | null }) =>
  profile.enabled === true && profile.webhook_api_version === '2';
const PAGE_SIZE = 100;
const MAX_PAGES = 10;

export const messageEvents = triggerGroup(spec, {
  key: 'messaging',
  name: 'Messaging Events',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        const page =
          ctx.input.pageToken === null
            ? 1
            : parseWithServiceError(
                z.number().int().min(2).max(MAX_PAGES),
                ctx.input.pageToken,
                'Invalid Telnyx messaging profile page.'
              );
        let result: Awaited<ReturnType<TelnyxClient['listMessagingProfiles']>>;
        try {
          result = await new TelnyxClient(ctx.auth).listMessagingProfiles({
            pageNumber: page,
            pageSize: PAGE_SIZE
          });
        } catch (error) {
          if (getUpstreamErrorStatus(error) === 403 || getUpstreamErrorStatus(error) === 404)
            return { targets: [], nextPageToken: null, isPartial: true };
          throw error;
        }
        if (result.meta?.page_number !== undefined && result.meta.page_number !== page)
          throw fail('Telnyx returned an unexpected messaging profile page.');
        const more =
          result.meta?.total_pages !== undefined
            ? page < result.meta.total_pages
            : result.data.length >= (result.meta?.page_size ?? PAGE_SIZE);
        const capped = more && page === MAX_PAGES;
        if (capped) ctx.warn('telnyx_profile_page_cap');
        const profiles = new Map(
          result.data.filter(canSendV2).map(profile => [profile.id, profile])
        );
        // Keep configured profiles visible so rediscovery does not prune registrations we own.
        return {
          targets: [...profiles.values()].map(profile => ({
            name: profile.name,
            metadata: {},
            webhookTargetIdentifier: profile.id,
            webhookTargetPayload: { profileId: profile.id },
            targetOwnership: 'multi_user' as const
          })),
          nextPageToken: more && !capped ? page + 1 : null,
          ...(capped ? { isPartial: true } : {})
        };
      },
      webhookRegister: async ctx => {
        const { profileId } = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Telnyx messaging profile.'
        );
        if (profileId !== ctx.input.webhookTargetIdentifier)
          throw fail('The Telnyx messaging profile identity changed.');
        const url = parseWithServiceError(
          webhookUrl,
          ctx.input.webhookUrl,
          'Use an HTTPS callback URL.'
        );
        const client = new TelnyxClient(ctx.auth);
        const key = await client.getWebhookPublicKey();
        const profile = await client.getMessagingProfile(profileId);
        if (
          !canSendV2(profile) ||
          profile.webhook_failover_url ||
          (profile.webhook_url && profile.webhook_url !== url)
        )
          throw fail(
            'Use an enabled v2 Telnyx messaging profile without an existing primary or failover callback.'
          );
        if (profile.webhook_url !== url) {
          try {
            const updated = await client.setMessagingWebhook(profileId, url);
            if (
              !canSendV2(updated) ||
              updated.webhook_url !== url ||
              updated.webhook_failover_url
            )
              throw fail('Telnyx did not confirm the requested messaging callback.');
          } catch (error) {
            const current = await client.getMessagingProfile(profileId);
            if (current.webhook_url === url) await client.setMessagingWebhook(profileId, null);
            throw error;
          }
        }
        return {
          webhookRegistrationIdentifier: profileId,
          webhookRegistrationPayload: { profileId, publicKey: key, webhookUrl: url }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Telnyx callback.'
        );
        const client = new TelnyxClient(ctx.auth);
        // The authorized profile and exact URL establish ownership. Key rotation
        // must not prevent removing the callback installed on that profile.
        const profile = await client.getMessagingProfile(saved.profileId);
        if (profile.webhook_url !== saved.webhookUrl) return;
        if (
          (await client.setMessagingWebhook(saved.profileId, null)).webhook_url ===
          saved.webhookUrl
        )
          throw fail('Telnyx did not remove the messaging callback.');
      }
    },
    process: async ctx => {
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST') return reject('method_invalid', 405, { Allow: 'POST' });
      const ts = request.headers.get('telnyx-timestamp');
      const signature = request.headers.get('telnyx-signature-ed25519');
      if (
        !ts ||
        !/^\d{10}$/.test(ts) ||
        !signature ||
        !/^[A-Za-z0-9+/]{86}==$/.test(signature)
      )
        return reject('signature_invalid', 401);
      if (Math.abs(Math.floor(Date.now() / 1000) - Number(ts)) > 300)
        return reject('timestamp_invalid', 401);
      let body: Buffer;
      try {
        body = Buffer.from(await request.arrayBuffer());
      } catch {
        return reject('body_unreadable', 400);
      }
      const key = createPublicKey({
        key: Buffer.concat([
          Buffer.from('302a300506032b6570032100', 'hex'),
          Buffer.from(saved.data.publicKey, 'base64')
        ]),
        format: 'der',
        type: 'spki'
      });
      if (
        !verify(
          null,
          Buffer.concat([Buffer.from(`${ts}|`), body]),
          key,
          Buffer.from(signature, 'base64')
        )
      )
        return reject('signature_invalid', 401);
      let raw: unknown;
      try {
        raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
      } catch {
        return reject('json_invalid', 400);
      }
      const event = envelope.safeParse(raw);
      if (!event.success) return reject('envelope_invalid', 400);
      if (!eventSchema.shape.event_type.safeParse(event.data.data.event_type).success)
        return reject('event_unsupported', 200);
      const parsed = eventSchema.safeParse(event.data.data);
      if (!parsed.success) return reject('event_invalid', 400);
      if (parsed.data.payload.messaging_profile_id !== saved.data.profileId)
        return reject('target_mismatch', 403);
      // Automatic webhook delivery is routed by the target subscription.
      return {
        response: { status: 200 },
        events: [{ payload: parsed.data, matchers: [], idempotencyKey: parsed.data.id }]
      };
    }
  })
  .routingMatchers(async () => [])
  .build();

const output = z.object({
  messageId: z.string(),
  messagingProfileId: z.string(),
  direction: z.string(),
  occurredAt: z.string(),
  from: z.string(),
  to: z.array(z.string()),
  message: eventSchema.shape.payload
});
const messageTrigger = (type: (typeof types)[number], key: string, name: string) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(messageEvents)
    .input(eventSchema)
    .output(output)
    .eventAttributes(['messageId', 'messagingProfileId', 'direction'])
    .matches(payload => eventSchema.safeParse(payload).data?.event_type === type)
    .map(async ({ input }) => ({
      type,
      id: input.id,
      output: {
        messageId: input.payload.id,
        messagingProfileId: input.payload.messaging_profile_id,
        direction: input.payload.direction,
        occurredAt: input.occurred_at,
        from: address(input.payload.from),
        to:
          typeof input.payload.to === 'string'
            ? [input.payload.to]
            : input.payload.to.map(address),
        message: input.payload
      }
    }))
    .build();

export const triggers = [
  messageTrigger('message.received', 'message_received', 'Message Received'),
  messageTrigger('message.sent', 'message_sent', 'Message Sent'),
  messageTrigger('message.finalized', 'message_finalized', 'Message Finalized')
];
