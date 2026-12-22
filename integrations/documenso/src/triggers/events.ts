import { createHash, randomBytes } from 'node:crypto';
import {
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import {
  documensoWebhookDigest,
  documensoWebhookMatcher,
  documensoWebhookSecret
} from '../lib/webhook-identity';
import { spec } from '../spec';

const definitions = {
  DOCUMENT_CREATED: ['document.created', 'Document Created'],
  DOCUMENT_SENT: ['document.sent', 'Document Sent'],
  DOCUMENT_OPENED: ['document.opened', 'Document Opened'],
  DOCUMENT_SIGNED: ['document.signed', 'Document Signed'],
  DOCUMENT_RECIPIENT_COMPLETED: [
    'document.recipient.completed',
    'Document Recipient Completed'
  ],
  DOCUMENT_COMPLETED: ['document.completed', 'Document Completed'],
  DOCUMENT_REJECTED: ['document.rejected', 'Document Rejected'],
  DOCUMENT_CANCELLED: ['document.cancelled', 'Document Cancelled'],
  RECIPIENT_EXPIRED: ['recipient.expired', 'Recipient Expired'],
  DOCUMENT_REMINDER_SENT: ['document.reminder.sent', 'Document Reminder Sent'],
  TEMPLATE_USED: ['template.used', 'Template Used']
} as const;
const userConfigSchema = z.object({});
const url = z.url({ protocol: /^https$/ });
const registration = z.object({ secret: documensoWebhookSecret, endpoint: url });
const headerSchema = z.object({ event: z.string().min(1) });
const date = z.iso.datetime({ offset: true });
const numberId = z.number().int().positive().safe();
const recipients = z.array(
  z.object({
    id: numberId,
    role: z.string().optional(),
    signingStatus: z.string().optional(),
    readStatus: z.string().optional(),
    signedAt: date.nullish()
  })
);
const eventSchema = z.object({
  event: z.enum(Object.keys(definitions) as (keyof typeof definitions)[]),
  createdAt: date,
  webhookEndpoint: url,
  payload: z.object({
    id: numberId,
    envelopeId: z.string().min(1),
    title: z.string(),
    status: z.string(),
    teamId: numberId.nullish(),
    templateId: numberId.nullish(),
    recipients: recipients.optional(),
    Recipient: recipients.optional()
  })
});
const outputSchema = z.object({
  envelopeId: z.string(),
  legacyId: numberId,
  title: z.string(),
  status: z.string(),
  teamId: numberId.nullish(),
  templateId: numberId.nullish(),
  recipients,
  occurredAt: date
});
function eventId(event: z.infer<typeof eventSchema>) {
  const ids = (event.payload.recipients ?? event.payload.Recipient ?? [])
    .map(r => r.id)
    .sort((a, b) => a - b);
  return createHash('sha256')
    .update(JSON.stringify([event.event, event.payload.envelopeId, event.createdAt, ids]))
    .digest('hex');
}

// https://docs.documenso.com/docs/developers/webhooks/events
export const documensoEvents = triggerGroup(spec, {
  key: 'signing_events',
  name: 'Signing Events',
  description: 'Receive Documenso document, recipient, and template-use events.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema,
      fullConfigSchema: registration,
      async setup(ctx) {
        const secret = randomBytes(32).toString('hex');
        const endpoint = parseWithServiceError(
          url,
          ctx.input.webhookUrl,
          'Use an HTTPS receive URL.'
        );
        return {
          webhookSetupDocument: [
            '1. Use a Documenso connection for the same team whose webhook you will configure. Put the secret below in the connection’s optional Webhook Secret field. Keep it private and use it only for this webhook.',
            `Secret: \`${secret}\``,
            '2. Complete this setup before saving or testing the URL in Documenso. Events and tests cannot be received while setup is pending.',
            `3. In **Team Settings → Webhooks**, have a team administrator create a webhook using \`${endpoint}\` and the same value in **Secret**. Select the desired events and save. This does not use the External 2FA endpoint.`,
            '4. To stop deliveries, disable or delete the webhook in Documenso. See [Webhook Setup](https://docs.documenso.com/docs/developers/webhooks/setup).'
          ].join('\n\n'),
          partialWebhookRegistrationPayload: { secret, endpoint }
        };
      },
      async finish(ctx) {
        const saved = parseWithServiceError(
          registration,
          ctx.input.partialWebhookRegistrationPayload,
          'Restart Documenso webhook setup to obtain a secret and endpoint.'
        );
        const endpoint = parseWithServiceError(
          url,
          ctx.input.webhookUrl,
          'Use an HTTPS receive URL.'
        );
        return { webhookRegistrationPayload: { secret: saved.secret, endpoint } };
      }
    },
    async process(ctx) {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `documenso_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST')
        return reject('method_not_allowed', 405, { Allow: 'POST' });
      const secret = request.headers.get('x-documenso-secret');
      // V1 uses a bearer secret; it does not sign the body or a timestamp.
      if (
        !documensoWebhookSecret.safeParse(secret).success ||
        !timingSafeStringEqual(saved.data.secret, secret)
      )
        return reject('secret_invalid', 401);
      let raw: unknown;
      try {
        raw = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return reject('body_invalid', 400);
      }
      const header = headerSchema.safeParse(raw);
      if (!header.success) return reject('payload_invalid', 400);
      if (!Object.hasOwn(definitions, header.data.event))
        return reject('event_unsupported', 200);
      const event = eventSchema.safeParse(raw);
      if (!event.success) return reject('payload_invalid', 400);
      if (new URL(event.data.webhookEndpoint).href !== new URL(saved.data.endpoint).href)
        return reject('endpoint_mismatch', 403);
      return {
        events: [
          {
            payload: event.data,
            matchers: [documensoWebhookMatcher(documensoWebhookDigest(saved.data.secret))],
            idempotencyKey: eventId(event.data)
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ({ auth }) =>
    auth.webhookDigest ? [documensoWebhookMatcher(auth.webhookDigest)] : []
  )
  .build();

export const documensoTriggers = eventSchema.shape.event.options.map(event => {
  const [type, name] = definitions[event];
  return SlateTrigger.create(spec, { key: event.toLowerCase(), name })
    .triggerGroup(documensoEvents)
    .input(eventSchema.extend({ event: z.literal(event) }))
    .output(outputSchema)
    .eventAttributes(['envelopeId', 'teamId', 'status', 'templateId'])
    .matches(payload => eventSchema.safeParse(payload).data?.event === event)
    .map(async ({ input }) => {
      const { id, envelopeId, title, status, teamId, templateId } = input.payload;
      return {
        id: eventId(input),
        type,
        output: {
          envelopeId,
          legacyId: id,
          title,
          status,
          teamId,
          templateId,
          recipients: input.payload.recipients ?? input.payload.Recipient ?? [],
          occurredAt: input.createdAt
        }
      };
    })
    .build();
});
