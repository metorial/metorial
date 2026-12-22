import { isIP } from 'node:net';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import {
  decodeWebhookSecret,
  deriveWebhookRoutingId,
  webhookRoutingIdSchema,
  webhookRoutingTokenSchema,
  webhookSecretSchema
} from '../lib/webhook-identity';
import { spec } from '../spec';

const signingFields = {
  webhookSecret: webhookSecretSchema,
  previousWebhookSecret: webhookSecretSchema.optional().meta({
    title: 'Previous Moz signing secret',
    description:
      'Leave blank for initial setup. Keep the old secret here only while Moz is rotating to the new one.'
  })
};
const userConfigSchema = z.object({
  ...signingFields,
  webhookRoutingToken: webhookRoutingTokenSchema
});
const registrationSchema = z.object({
  ...signingFields,
  webhookRoutingId: webhookRoutingIdSchema
});
const families = ['created', 'updated', 'canceled', 'closed'] as const;
const eventTypes = [
  'local.location.created',
  'local.location.updated',
  'local.location.canceled',
  'local.location.closed'
] as const;
const idPattern = /^msg_[A-Za-z0-9_-]+$/;
const deliveryId = z.string().max(128).regex(idPattern);
const envelope = z.object({ type: z.string().min(1) });
const eventSchema = z.object({
  type: z.enum(eventTypes),
  deliveryId,
  occurredAt: z.iso.datetime(),
  locationId: z.number().int().positive()
});
const bodySchema = z.object({
  type: eventSchema.shape.type,
  timestamp: eventSchema.shape.occurredAt,
  data: z.object({ location_id: eventSchema.shape.locationId })
});

export const locationEvents = triggerGroup(spec, {
  key: 'location_events',
  name: 'Location Events',
  description: 'Receives changes to locations in a Moz Local Enterprise account.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema,
      fullConfigSchema: registrationSchema,
      setup: async ctx => {
        let url: URL | undefined;
        try {
          url = new URL(ctx.input.webhookUrl);
        } catch {
          // Invalid URLs receive the same setup error as unsupported URLs.
        }
        if (
          !url ||
          url.protocol !== 'https:' ||
          !url.hostname.includes('.') ||
          isIP(url.hostname) ||
          url.username ||
          url.password ||
          url.hash ||
          ctx.input.webhookUrl.length > 255
        )
          throw createApiServiceError(
            'Moz requires an HTTPS receiving URL with a public hostname and at most 255 characters.'
          );
        return {
          partialWebhookRegistrationPayload: {},
          webhookSetupDocument: [
            '1. Contact your Moz Local Enterprise account manager with your Moz account email, the receiving URL below, and the location events to enable.',
            `   Receiving URL: \`${ctx.input.webhookUrl}\``,
            `   Events: ${eventTypes.map(type => `\`${type}\``).join(', ')}.`,
            '2. Generate a private pairing token with `openssl rand -hex 32`. Save it in your password manager and enter it in the API Token connection for this same Moz Local Enterprise account. Do not share it with Moz, put it in the URL, or reuse it for another webhook.',
            '3. Enter that same pairing token here alongside the signing secret Moz issues for this URL. Leave the previous signing secret blank. The URL rejects requests until setup is complete, so coordinate with Moz to complete setup before testing or enabling delivery. Confirm a signed delivery reaches the intended connection.',
            '4. To rotate the signing secret, ask Moz for an overlap. Update the webhook setup with the new secret and keep the old one in the Previous Moz signing secret field. Reuse the same pairing token and leave the API Token connection unchanged.',
            '5. Confirm delivery with the new secret, then remove the previous secret after Moz ends the overlap. Contact Moz to change the URL or events or to disable deliveries.'
          ].join('\n')
        };
      },
      finish: async ctx => {
        const { webhookRoutingToken, ...signing } = parseWithServiceError(
          userConfigSchema,
          ctx.input.userWebhookRegistrationPayload,
          'Provide the private 64-character hexadecimal pairing token and the whsec_ signing secret issued by Moz for this URL.'
        );
        return {
          webhookRegistrationPayload: {
            ...signing,
            webhookRoutingId: deriveWebhookRoutingId(webhookRoutingToken)
          }
        };
      }
    },
    // https://cdn.moz.com/api/docs/guides/webhooks
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `moz_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registrationSchema.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const id = deliveryId.safeParse(request.headers.get('webhook-id'));
      const timestamp = request.headers.get('webhook-timestamp');
      const signatures = (request.headers.get('webhook-signature') ?? '').split(/ +/);
      if (!id.success || !timestamp || !/^\d{1,12}$/.test(timestamp))
        return skip('headers_invalid', 401);
      if (Math.abs(Date.now() - Number(timestamp) * 1000) > 300_000)
        return skip('timestamp_stale', 401);

      let raw: Buffer;
      try {
        raw = Buffer.from(await request.arrayBuffer());
      } catch {
        return skip('body_invalid', 400);
      }
      const signed = Buffer.concat([Buffer.from(`${id.data}.${timestamp}.`), raw]);
      const secrets = [decodeWebhookSecret(saved.data.webhookSecret)];
      if (saved.data.previousWebhookSecret)
        secrets.push(decodeWebhookSecret(saved.data.previousWebhookSecret));
      if (
        !signatures.some(
          signature =>
            /^v1,[A-Za-z0-9+/]{43}=$/.test(signature) &&
            secrets.some(secret =>
              verifyHmacSignature({
                secret,
                payload: signed,
                signature,
                prefix: 'v1,',
                digest: 'base64'
              })
            )
        )
      )
        return skip('signature_invalid', 401);

      let json: unknown;
      try {
        json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('json_invalid', 400);
      }
      const kind = envelope.safeParse(json);
      if (!kind.success) return skip('envelope_invalid', 400);
      if (!eventSchema.shape.type.safeParse(kind.data.type).success)
        return skip('event_unsupported', 200);
      const event = bodySchema.safeParse(json);
      if (!event.success) return skip('envelope_invalid', 400);
      // Route only after proving this delivery was signed for the registered endpoint.
      return {
        events: [
          {
            payload: {
              type: event.data.type,
              deliveryId: id.data,
              occurredAt: event.data.timestamp,
              locationId: event.data.data.location_id
            },
            matchers: [{ endpointId: saved.data.webhookRoutingId }],
            idempotencyKey: id.data
          }
        ],
        response: { status: 204, body: null }
      };
    }
  })
  .routingMatchers(async ctx =>
    ctx.auth.webhookRoutingId ? [{ endpointId: ctx.auth.webhookRoutingId }] : []
  )
  .build();

export const locationTriggers = families.map(family => {
  const type = `local.location.${family}` as const;
  const input = eventSchema.extend({ type: z.literal(type) });
  return SlateTrigger.create(spec, {
    key: `location_${family}`,
    name: `Location ${family[0]!.toUpperCase()}${family.slice(1)}`
  })
    .triggerGroup(locationEvents)
    .authMethods(['api_token'])
    .input(input)
    .output(eventSchema.omit({ type: true }))
    .eventAttributes(['locationId'])
    .matches(value => input.safeParse(value).success)
    .map(async ({ input: { type, ...output } }) => ({ type, id: output.deliveryId, output }))
    .build();
});
