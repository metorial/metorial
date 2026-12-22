import { createHash } from 'node:crypto';
import {
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import {
  docusealSigningSecret,
  docusealWebhookDigest,
  docusealWebhookMatcher
} from '../lib/webhook-identity';
import { spec } from '../spec';

const types = {
  'form.viewed': 'Form Viewed',
  'form.started': 'Form Started',
  'form.completed': 'Form Completed',
  'form.declined': 'Form Declined',
  'submission.created': 'Submission Created',
  'submission.completed': 'Submission Completed',
  'submission.expired': 'Submission Expired',
  'submission.archived': 'Submission Archived'
} as const;
const registration = z.object({
  signingSecret: docusealSigningSecret.describe(
    'Signing secret from the selected webhook’s HMAC tab.'
  )
});
const id = z.number().int().positive().safe();
const relatedTemplate = z.object({ id, name: z.string().nullish() });
const submitter = z.object({ id, status: z.string().nullish() });
const envelope = z.object({ event_type: z.string().min(1) });
const eventSchema = envelope.extend({
  event_type: z.enum(Object.keys(types) as (keyof typeof types)[]),
  timestamp: z.iso.datetime({ offset: true }),
  data: z.object({
    id,
    name: z.string().nullish(),
    status: z.string().nullish(),
    submission_id: id.nullish(),
    template_id: id.nullish(),
    template: relatedTemplate.nullish(),
    submission: z.object({ id, template_id: id.nullish() }).nullish(),
    submitters: z.array(submitter.partial({ id: true })).nullish(),
    external_id: z.string().nullish()
  })
});
const outputSchema = z.object({
  resourceId: id,
  submissionId: id.nullish(),
  templateId: id.nullish(),
  submitterId: id.optional(),
  name: z.string().nullish(),
  status: z.string().nullish(),
  externalId: z.string().nullish(),
  template: relatedTemplate.nullish(),
  submitters: z.array(submitter).optional(),
  occurredAt: eventSchema.shape.timestamp
});
const eventId = (event: z.infer<typeof eventSchema>) =>
  createHash('sha256')
    .update(JSON.stringify([event.event_type, event.data.id, event.timestamp]))
    .digest('hex');

// https://www.docuseal.com/resources/use-webhooks
// https://www.docuseal.com/docs/api#webhooks
export const docusealEvents = triggerGroup(spec, {
  key: 'signing_events',
  name: 'Signing Events',
  description: 'Receive DocuSeal notifications for forms and submissions.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registration,
      fullConfigSchema: registration,
      async setup(ctx) {
        return {
          webhookSetupDocument: [
            '1. In the Console for the same DocuSeal team and mode as the connected API key, go to **Webhooks**. Use a new webhook. If its signing secret is not available until you save it, start with a placeholder such as `https://example.invalid/docuseal`.',
            '2. Open **Security → HMAC**, reveal the `whsec_…` signing secret, and enter it here. Enter it in the connection’s optional Webhook Signing Secret field as well to link this endpoint to that connection.',
            '3. Complete this setup before saving or testing the receive URL in DocuSeal. It cannot receive events while setup is pending.',
            `4. Set the webhook URL to \`${ctx.input.webhookUrl}\`, select the desired form and submission events, and save. Use the completed setup’s URL if it differs.`,
            '5. To stop deliveries, delete the webhook in DocuSeal. See [Use Webhooks](https://www.docuseal.com/resources/use-webhooks).'
          ].join('\n\n'),
          partialWebhookRegistrationPayload: {}
        };
      },
      async finish(ctx) {
        return {
          webhookRegistrationPayload: parseWithServiceError(
            registration,
            ctx.input.userWebhookRegistrationPayload,
            'Enter the signing secret from the DocuSeal webhook HMAC tab.'
          )
        };
      }
    },
    async process(ctx) {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `docuseal_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST')
        return reject('method_not_allowed', 405, { Allow: 'POST' });
      const header = request.headers.get('x-docuseal-signature');
      const signature = header && /^(\d{1,15})\.([a-f0-9]{64})$/.exec(header);
      if (!signature) return reject('signature_format', 401);
      const [, timestamp, digest] = signature;
      if (!timestamp || !digest || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300)
        return reject('timestamp_outside_window', 401);
      let raw: Buffer;
      try {
        raw = Buffer.from(await request.arrayBuffer());
      } catch {
        return reject('body_invalid', 400);
      }
      // The endpoint-specific HMAC key identifies this registration. The payload
      // has resource IDs, but no documented account or webhook ID.
      if (
        !verifyHmacSignature({
          secret: saved.data.signingSecret,
          payload: Buffer.concat([Buffer.from(`${timestamp}.`), raw]),
          signature: digest,
          digest: 'hex'
        })
      )
        return reject('signature_invalid', 401);

      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return reject('body_invalid', 400);
      }
      const tag = envelope.safeParse(body);
      if (!tag.success) return reject('payload_invalid', 400);
      if (!Object.hasOwn(types, tag.data.event_type)) return reject('event_unsupported', 200);
      const event = eventSchema.safeParse(body);
      if (!event.success) return reject('payload_invalid', 400);
      return {
        events: [
          {
            payload: event.data,
            matchers: [
              docusealWebhookMatcher(docusealWebhookDigest(saved.data.signingSecret))
            ],
            idempotencyKey: eventId(event.data)
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ({ auth }) =>
    auth.webhookDigest ? [docusealWebhookMatcher(auth.webhookDigest)] : []
  )
  .build();

export const docusealTriggers = eventSchema.shape.event_type.options.map(type =>
  SlateTrigger.create(spec, { key: type.replace('.', '_'), name: types[type] })
    .triggerGroup(docusealEvents)
    .input(eventSchema.extend({ event_type: z.literal(type) }))
    .output(outputSchema)
    .eventAttributes(['resourceId', 'submissionId', 'templateId', 'submitterId', 'status'])
    .matches(payload => eventSchema.safeParse(payload).data?.event_type === type)
    .map(async ({ input }) => {
      const { data } = input;
      return {
        id: eventId(input),
        type,
        output: {
          resourceId: data.id,
          submissionId: type.startsWith('submission.')
            ? data.id
            : (data.submission_id ?? data.submission?.id),
          templateId: data.template_id ?? data.template?.id ?? data.submission?.template_id,
          submitterId: type.startsWith('form.') ? data.id : undefined,
          name: data.name,
          status: data.status,
          externalId: data.external_id,
          template: data.template,
          submitters: type.startsWith('submission.')
            ? data.submitters?.flatMap(({ id, status }) =>
                id === undefined ? [] : [{ id, status }]
              )
            : undefined,
          occurredAt: input.timestamp
        }
      };
    })
    .build()
);
