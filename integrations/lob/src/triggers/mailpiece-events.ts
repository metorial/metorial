import {
  createApiServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import {
  environment,
  secretDigest,
  signingSecret,
  webhookMatcher
} from '../lib/webhook-identity';
import { spec } from '../spec';

const setupSchema = z.object({
  mode: environment.describe(
    'The Test or Live environment selected in the Lob Webhooks dashboard.'
  ),
  signingSecret
});
const lifecycle = [
  'created',
  'rejected',
  'rendered_pdf',
  'rendered_thumbnails',
  'deleted',
  'mailed',
  'in_transit',
  'in_local_area',
  'processed_for_delivery',
  'delivered',
  'failed',
  're-routed',
  'returned_to_sender',
  'informed_delivery.email_sent',
  'informed_delivery.email_opened',
  'informed_delivery.email_clicked_through'
] as const;
const letterOnly = [
  'certified.mailed',
  'certified.in_transit',
  'certified.in_local_area',
  'certified.processed_for_delivery',
  'certified.delivered',
  'certified.pickup_available',
  'certified.issue',
  'certified.re-routed',
  'certified.returned_to_sender',
  'return_envelope.created',
  'return_envelope.in_transit',
  'return_envelope.in_local_area',
  'return_envelope.processed_for_delivery',
  'return_envelope.re-routed',
  'return_envelope.returned_to_sender',
  'return_envelope.delivered',
  'return_envelope.international_exit',
  'return_envelope.re_routed'
] as const;
const families = [
  [
    'postcard',
    'postcard_event',
    'Postcard Event',
    [...lifecycle, 'international_exit', 'viewed']
  ],
  [
    'letter',
    'letter_event',
    'Letter Event',
    [...lifecycle, 'international_exit', 'viewed', ...letterOnly]
  ],
  [
    'self_mailer',
    'self_mailer_event',
    'Self-Mailer Event',
    [...lifecycle, 'international_exit', 'viewed']
  ],
  ['check', 'check_event', 'Check Event', [...lifecycle, 'international_exit']]
] as const;
const resource = z.enum(['postcard', 'letter', 'self_mailer', 'check']);
const catalog = new Map<string, z.infer<typeof resource>>(
  families.flatMap(([kind, , , names]) =>
    names.map(name => [`${kind}.${name}`, kind] as const)
  )
);
const typeId = z.string().min(1).max(128);
const tracking = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  time: z.string().nullish(),
  location: z.string().nullish(),
  details: z
    .object({
      event: z
        .string()
        .regex(/^[a-z][a-z0-9_]{0,63}$/)
        .optional(),
      action_required: z.boolean().optional()
    })
    .nullish()
});
// Invalid optional details should not prevent delivery of the mailpiece event.
const providerTracking = tracking.extend({ details: tracking.shape.details.catch(undefined) });
const envelope = z.object({
  id: z
    .string()
    .regex(/^evt_[a-zA-Z0-9_]+$/)
    .max(128),
  object: z.literal('event'),
  event_type: z.object({ id: typeId }),
  reference_id: z.string().min(1).max(128),
  date_created: z.iso.datetime({ offset: true }),
  body: z.object({ tracking_events: z.array(providerTracking).nullish() })
});
const eventSchema = z.object({
  eventId: envelope.shape.id,
  eventType: typeId,
  mailpieceId: envelope.shape.reference_id,
  mailpieceType: resource,
  occurredAt: envelope.shape.date_created,
  environment,
  trackingEvents: z.array(tracking)
});
const isoTimestamp = z.iso.datetime({ offset: true });

// Lob specifies the raw timestamp as signature input but does not publish its
// format. Interpret unambiguous representations only for the freshness check.
const timestampMs = (timestamp: string) => {
  if (/^\d{10}$/.test(timestamp)) return Number(timestamp) * 1000;
  if (/^\d{13}$/.test(timestamp)) return Number(timestamp);
  if (isoTimestamp.safeParse(timestamp).success) return Date.parse(timestamp);
  return Number.NaN;
};

// https://docs.lob.com/#tag/Events
// https://help.lob.com/print-and-mail/getting-data-and-results/using-webhooks
export const mailpieceEvents = triggerGroup(spec, {
  key: 'mailpiece_events',
  name: 'Mailpiece Events',
  description: 'Receive postcard, letter, self-mailer, and check lifecycle events from Lob.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: setupSchema,
      fullConfigSchema: setupSchema,
      setup: async ctx => ({
        webhookSetupDocument: [
          '1. In the Lob Dashboard, open **Webhooks**, select **Test** or **Live**, and create an endpoint for your chosen mailpiece events. If it does not exist yet, use a private HTTPS URL you control so you can open its **Details** page.',
          '2. Copy the signing secret from **Details**, and enter it here with the selected environment. On your Lob connection, use the matching secret API key (Test or Live) and enter the same signing secret.',
          '3. Save this setup before saving or testing the callback URL in Lob. The callback rejects requests until setup is complete. Debugger deliveries use a different key and are not accepted.',
          `4. Edit your Lob webhook URL to \`${ctx.input.webhookUrl}\`. To stop deliveries, delete the webhook in Lob; if you rotate the secret, update this registration and the connection.`
        ].join('\n'),
        partialWebhookRegistrationPayload: {}
      }),
      finish: async ctx => {
        const saved = setupSchema.safeParse(ctx.input.userWebhookRegistrationPayload);
        if (!saved.success)
          throw createApiServiceError(
            'Provide the Lob environment and webhook signing secret.'
          );
        return { webhookRegistrationPayload: saved.data };
      }
    },
    process: async ctx => {
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `lob_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = setupSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST') return skip('method_not_allowed', 405, { Allow: 'POST' });
      const raw = Buffer.from(await request.arrayBuffer());
      const timestamp = request.headers.get('Lob-Signature-Timestamp');
      const signature = request.headers.get('Lob-Signature');
      const signedAt = timestamp ? timestampMs(timestamp) : Number.NaN;
      if (
        !timestamp ||
        !Number.isFinite(signedAt) ||
        !signature ||
        !/^[a-f0-9]{64}$/i.test(signature)
      )
        return skip('signature_invalid', 401);
      if (Math.abs(Date.now() - signedAt) > 300_000)
        return skip('timestamp_outside_window', 401);
      if (
        !verifyHmacSignature({
          secret: saved.data.signingSecret,
          signature: signature.toLowerCase(),
          payload: Buffer.concat([Buffer.from(`${timestamp}.`), raw]),
          digest: 'hex'
        })
      )
        return skip('signature_invalid', 401);

      let payload: unknown;
      try {
        payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('body_invalid', 400);
      }
      const parsed = envelope.safeParse(payload);
      if (!parsed.success) return skip('payload_invalid', 400);
      const event = parsed.data;
      const kind = catalog.get(event.event_type.id);
      if (!kind) return skip('unsupported_event', 200);
      // The public payload has no account, webhook, or mode identifier. The unique,
      // verified endpoint secret binds the event to the saved endpoint/environment.
      const mode = saved.data.mode;
      return {
        events: [
          {
            payload: {
              eventId: event.id,
              eventType: event.event_type.id,
              mailpieceId: event.reference_id,
              mailpieceType: kind,
              occurredAt: event.date_created,
              environment: mode,
              trackingEvents: event.body.tracking_events ?? []
            },
            idempotencyKey: event.id,
            matchers: [webhookMatcher(mode, secretDigest(saved.data.signingSecret))]
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx => {
    const mode = environment.safeParse(/^(test|live)_(?!pub)[^_\s]/.exec(ctx.auth.token)?.[1]);
    return mode.success && ctx.auth.webhookSecretDigest
      ? [webhookMatcher(mode.data, ctx.auth.webhookSecretDigest)]
      : [];
  })
  .build();

export const mailpieceTriggers = families.map(([kind, key, name]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(mailpieceEvents)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['mailpieceId', 'mailpieceType', 'eventType', 'environment'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return (
        event.success &&
        event.data.mailpieceType === kind &&
        catalog.get(event.data.eventType) === kind
      );
    })
    .map(async ({ input }) => ({ type: input.eventType, id: input.eventId, output: input }))
    .build()
);
