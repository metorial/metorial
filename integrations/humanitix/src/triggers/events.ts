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
import { pairingTokenSchema, webhookBinding } from '../lib/webhook-binding';
import { spec } from '../spec';

const decodeKey = (secret: string) => Buffer.from(secret.slice(6), 'base64');
const secretSchema = z
  .string()
  .trim()
  .max(512)
  .regex(/^whsec_[A-Za-z0-9+/]+={0,2}$/)
  .refine(secret => {
    const key = decodeKey(secret);
    const canonical = key.toString('base64');
    return (
      key.length > 0 && [canonical, canonical.replace(/=+$/, '')].includes(secret.slice(6))
    );
  })
  .meta({
    title: 'Humanitix signing secret',
    description: 'The whsec_ secret from the Humanitix endpoint.'
  });
const userConfigSchema = z.object({
  signingSecret: secretSchema,
  pairingToken: pairingTokenSchema
});
const registrationSchema = z.object({
  signingSecret: secretSchema,
  binding: z.string().regex(/^[a-f0-9]{64}$/)
});

const id = z.string().regex(/^[a-f0-9]{24}$/i);
const time = z.iso.datetime({ offset: true });
const deliveryId = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[^\s,]+$/);
const order = z.looseObject({ _id: id, eventId: id.optional() });
const ticket = z.looseObject({ _id: id, orderId: id, eventId: id });
const event = z.looseObject({ _id: id });
const scan = z.looseObject({
  order,
  ticketId: id,
  source: z.string(),
  scannedAt: time
});
const alphaTypes = {
  'order.completed': ['Order Completed', z.looseObject({ order })],
  'order.refunded': [
    'Order Refunded',
    z.looseObject({
      order,
      refundId: id,
      refunds: z.array(z.looseObject({ _id: id, total: z.number() }))
    })
  ],
  'ticket.created': ['Ticket Created', z.looseObject({ ticket })],
  'ticket.cancelled': [
    'Ticket Cancelled',
    z.looseObject({ order, ticketId: id, cause: z.string() })
  ],
  'ticket.checked_in': ['Ticket Checked In', scan],
  'ticket.checked_out': ['Ticket Checked Out', scan],
  'event.created': ['Event Created', z.looseObject({ event })],
  'event.published': ['Event Published', z.looseObject({ event })],
  'event.unpublished': ['Event Unpublished', z.looseObject({ event })]
} as const;
const typeSchema = z.enum(Object.keys(alphaTypes) as (keyof typeof alphaTypes)[]);
const envelope = z.object({
  type: z.string().min(1),
  timestamp: time,
  data: z.unknown()
});
const testData = z.object({ subscriptionId: id });
const outputSchema = z.object({
  deliveryId,
  occurredAt: time,
  eventId: id.optional(),
  orderId: id.optional(),
  ticketId: id.optional(),
  data: z.record(z.string(), z.unknown())
});
const eventSchema = outputSchema.extend({ type: typeSchema });

export const humanitixEvents = triggerGroup(spec, {
  key: 'humanitix_events',
  name: 'Humanitix Events',
  description:
    'Receives order, ticket and event changes for a Humanitix account with early webhook access.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema,
      fullConfigSchema: registrationSchema,
      setup: async ctx => {
        const address = ctx.input.webhookUrl;
        const parsed = URL.canParse(address) ? new URL(address) : undefined;
        const port = parsed?.port ? Number(parsed.port) : 443;
        if (
          !parsed ||
          parsed.protocol !== 'https:' ||
          parsed.username ||
          parsed.password ||
          address.includes('#') ||
          address.length > 2048 ||
          isIP(parsed.hostname.replace(/^\[|\]$/g, '')) ||
          !parsed.hostname.includes('.') ||
          (port !== 443 && port !== 80 && port < 1024)
        ) {
          throw createApiServiceError('Humanitix requires a public HTTPS receiving URL.');
        }
        return {
          partialWebhookRegistrationPayload: {},
          webhookSetupDocument: [
            '1. Use a Humanitix account with the Insiders webhooks feature. Generate a private pairing token with `openssl rand -hex 32`. Add it to the API Key connection for the same Humanitix account; do not share it with Humanitix or put it in the URL.',
            '2. In Humanitix, open **Account → Advanced → Webhooks → Add endpoint**. Add the URL below, choose the event types and confirm with your one-time code. Leave the endpoint off ("Turn off") until the setup is complete.',
            `   URL: \`${address}\``,
            `   Events: ${Object.keys(alphaTypes)
              .map(type => `\`${type}\``)
              .join(', ')}.`,
            '3. Copy the `whsec_` signing secret shown once by Humanitix. Enter it here together with your pairing token. The URL rejects requests until setup is complete; do not send a test or enable delivery before then.',
            '4. Use **Send test event** and check its HTTP status in the Humanitix delivery log. Enable delivery only after the test returns exactly **204 No Content**. A 200 does not confirm the signature; recheck the setup and signing secret before retesting. When rolling the signing secret, choose an overlap and update the saved secret before the old one stops signing; keep the same pairing token.'
          ].join('\n')
        };
      },
      finish: async ctx => {
        const { signingSecret, pairingToken } = parseWithServiceError(
          userConfigSchema,
          ctx.input.userWebhookRegistrationPayload,
          'Provide the Humanitix signing secret and the private 64-character hexadecimal pairing token.'
        );
        return {
          webhookRegistrationPayload: { signingSecret, binding: webhookBinding(pairingToken) }
        };
      }
    },
    // https://humanitix.stoplight.io/docs/humanitix-public-api/webhooks
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `humanitix_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registrationSchema.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const delivery = deliveryId.safeParse(request.headers.get('webhook-id'));
      const timestamp = request.headers.get('webhook-timestamp');
      const signatures = (request.headers.get('webhook-signature') ?? '').split(/ +/);
      if (!delivery.success || !timestamp || !/^\d{1,12}$/.test(timestamp))
        return skip('headers_invalid', 400);
      if (Math.abs(Date.now() - Number(timestamp) * 1000) > 300_000)
        return skip('timestamp_stale', 400);

      let raw: Buffer;
      try {
        raw = Buffer.from(await request.arrayBuffer());
      } catch {
        return skip('body_invalid', 400);
      }
      const signed = Buffer.concat([Buffer.from(`${delivery.data}.${timestamp}.`), raw]);
      const secret = decodeKey(saved.data.signingSecret);
      if (
        !signatures.some(
          signature =>
            /^v1,[A-Za-z0-9+/]{43}=$/.test(signature) &&
            verifyHmacSignature({
              secret,
              signature,
              prefix: 'v1,',
              digest: 'base64',
              payload: signed
            })
        )
      ) {
        return skip('signature_invalid', 400);
      }

      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('json_invalid', 400);
      }
      const parsed = envelope.safeParse(body);
      if (!parsed.success) return skip('envelope_invalid', 400);
      if (parsed.data.type === 'webhook.test') {
        if (!testData.safeParse(parsed.data.data).success) return skip('test_invalid', 400);
        return { events: [], response: { status: 204, body: null } };
      }
      const type = typeSchema.safeParse(parsed.data.type);
      if (!type.success) return skip('event_unsupported', 200);
      const data = alphaTypes[type.data][1].safeParse(parsed.data.data);
      if (!data.success) return skip('envelope_invalid', 400);

      const orderFields = order.safeParse(data.data.order);
      const eventFields = event.safeParse(data.data.event);
      const ticketFields = ticket.safeParse(data.data.ticket);
      const ticketId = id.safeParse(data.data.ticketId);
      const payload = eventSchema.safeParse({
        type: type.data,
        deliveryId: delivery.data,
        occurredAt: parsed.data.timestamp,
        eventId:
          eventFields.data?._id ?? ticketFields.data?.eventId ?? orderFields.data?.eventId,
        orderId: ticketFields.data?.orderId ?? orderFields.data?._id,
        ticketId: ticketFields.data?._id ?? ticketId.data,
        data: data.data
      });
      if (!payload.success) return skip('envelope_invalid', 400);
      // Humanitix signs with a unique secret for this endpoint. Business
      // deliveries do not carry the subscription ID (only test pings do).
      return {
        events: [
          {
            payload: payload.data,
            matchers: [{ binding: saved.data.binding }],
            idempotencyKey: delivery.data
          }
        ],
        response: { status: 204, body: null }
      };
    }
  })
  .routingMatchers(async ctx =>
    ctx.auth.webhookBinding ? [{ binding: ctx.auth.webhookBinding }] : []
  )
  .build();

export const humanitixTriggers = typeSchema.options.map(type => {
  const input = eventSchema.extend({ type: z.literal(type) });
  return SlateTrigger.create(spec, { key: type.replace('.', '_'), name: alphaTypes[type][0] })
    .triggerGroup(humanitixEvents)
    .input(input)
    .output(outputSchema)
    .eventAttributes(['eventId', 'orderId', 'ticketId'])
    .matches(payload => input.safeParse(payload).success)
    .map(async ({ input: { type, ...output } }) => ({ type, id: output.deliveryId, output }))
    .build();
});
