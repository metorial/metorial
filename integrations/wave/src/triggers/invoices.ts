import {
  allOf,
  anyOf,
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { WaveClient } from '../lib/client';
import { spec } from '../spec';

const eventTypes = [
  'invoice.approved',
  'invoice.overdue',
  'invoice.viewed',
  'invoice.paid'
] as const;
const rawId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const globalId = (
  kind: 'Business' | 'Invoice' | 'Customer',
  businessId: string,
  id?: string
) =>
  Buffer.from(`Business:${businessId}${kind === 'Business' ? '' : `;${kind}:${id}`}`).toString(
    'base64'
  );
const businessIdSchema = z
  .string()
  .max(256)
  .refine(id => {
    const decoded = Buffer.from(id, 'base64').toString('utf8');
    const raw = decoded.slice('Business:'.length);
    return rawId.safeParse(raw).success && id === globalId('Business', raw);
  });
const registrationSchema = z.object({
  signingSecret: z.string().min(1).max(512).meta({ title: 'Webhook Signing Secret' }),
  businessIds: z
    .array(businessIdSchema)
    .min(1)
    .max(100)
    .meta({ title: 'Wave Businesses' })
    .describe(
      'Copy the business IDs from List Businesses for the businesses that should deliver invoice events.'
    )
});
const envelopeSchema = z.object({
  event_id: z.string().min(1).max(256),
  event_type: z.string().min(1),
  business_id: rawId,
  data: z.record(z.string(), z.unknown())
});
const eventSchema = envelopeSchema.extend({
  event_type: z.enum(eventTypes),
  data: z.object({
    invoice_id: rawId,
    customer_id: rawId,
    currency_code: z.string(),
    amount: z.string().optional(),
    amount_paid: z.string().optional(),
    invoice_balance: z.string().optional(),
    remaining_balance: z.string().optional(),
    due_date: z.string().optional(),
    issue_date: z.string().optional(),
    paid_date: z.string().optional(),
    view_timestamp: z.string().optional()
  })
});
const outputSchema = z.object({
  eventId: z.string(),
  eventType: z.enum(eventTypes),
  businessId: businessIdSchema,
  invoiceId: z.string(),
  customerId: z.string(),
  currencyCode: z.string(),
  amount: z.string().optional(),
  amountPaid: z.string().optional(),
  invoiceBalance: z.string().optional(),
  remainingBalance: z.string().optional(),
  dueDate: z.string().optional(),
  issueDate: z.string().optional(),
  paidDate: z.string().optional(),
  viewedAt: z.string().optional()
});
const matcher = (businessId: string) => ({ businessId });

export const invoiceEvents = triggerGroup(spec, {
  key: 'invoice_events',
  name: 'Invoice Events',
  description: 'Receive invoice activity from your Wave application.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registrationSchema,
      fullConfigSchema: registrationSchema,
      setup: async ({ input }) => ({
        partialWebhookRegistrationPayload: {},
        webhookSetupDocument: [
          'Use the OAuth application connected to your Wave Pro account.',
          'Open Wave Developer Portal → Webhooks, choose the application, and copy its signing secret. Enter it here with the business IDs from List Businesses.',
          'Complete this setup and wait for the registration to be active before saving or testing the endpoint in Wave.',
          `In Wave, set the endpoint URL to \`${input.webhookUrl}\`. Under Listening, select ${eventTypes.map(type => `\`${type}\``).join(', ')} and save.`,
          'Authorize the same OAuth application with invoice and business read access.'
        ].join('\n\n')
      }),
      finish: async ({ input }) => ({
        webhookRegistrationPayload: parseWithServiceError(
          registrationSchema,
          {
            ...input.partialWebhookRegistrationPayload,
            ...input.userWebhookRegistrationPayload
          },
          'Enter a Wave webhook signing secret and valid business IDs from List Businesses.'
        )
      })
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn(`wave_webhook_${reason}`);
        return skipWebhook(`wave_webhook_${reason}`, { status, headers, body: '' });
      };
      const registration = registrationSchema.safeParse(webhookRegistrationPayload);
      if (!registration.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const header = request.headers.get('x-wave-signature');
      const signatureParts = /^t=(\d{1,12}),v1=([a-f0-9]{64})$/.exec(header ?? '');
      if (!signatureParts) return skip('signature_invalid', 401);
      const [, timestamp, signature] = signatureParts;
      if (!timestamp || !signature) return skip('signature_invalid', 401);
      if (
        request.headers.get('x-wave-timestamp') !== timestamp ||
        Math.abs(Date.now() / 1000 - Number(timestamp)) > 300
      )
        return skip('timestamp_invalid', 401);

      const raw = Buffer.from(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: registration.data.signingSecret,
          signature,
          digest: 'hex',
          payload: Buffer.concat([Buffer.from(`${timestamp}.`), raw])
        })
      )
        return skip('signature_invalid', 401);

      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('json_invalid', 400);
      }
      const envelope = envelopeSchema.safeParse(body);
      if (!envelope.success) return skip('envelope_invalid', 400);
      const businessId = globalId('Business', envelope.data.business_id);
      if (!registration.data.businessIds.includes(businessId))
        return skip('business_mismatch', 403);
      if (!eventSchema.shape.event_type.safeParse(envelope.data.event_type).success)
        return skip('event_unsupported', 200);
      const event = eventSchema.safeParse(envelope.data);
      if (!event.success) return skip('event_invalid', 400);
      return {
        response: { status: 200, body: '' },
        events: [
          {
            payload: event.data,
            matchers: [matcher(businessId)],
            idempotencyKey: event.data.event_id
          }
        ]
      };
    }
  })
  .routingMatchers(async ctx => {
    const client = new WaveClient(ctx.auth.token);
    const businesses = new Set<string>();
    for (let page = 1; page <= 50; page++) {
      const result = await client.listBusinesses(page, 20);
      for (const business of result.items) {
        if (businessIdSchema.safeParse(business.id).success) businesses.add(business.id);
      }
      if (page >= result.pageInfo.totalPages) return [...businesses].map(matcher);
    }
    throw createApiServiceError('Wave business discovery exceeded 50 pages.');
  })
  .build();

export const invoiceActivity = SlateTrigger.create(spec, {
  key: 'invoice_activity',
  name: 'Invoice Activity',
  description: 'An invoice was approved, became overdue, was viewed, or was paid.'
})
  .triggerGroup(invoiceEvents)
  .scopes(allOf('business:read', anyOf('invoice:read', 'invoice:*')))
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['businessId', 'invoiceId', 'eventType'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: input.event_type,
    id: input.event_id,
    output: {
      eventId: input.event_id,
      eventType: input.event_type,
      businessId: globalId('Business', input.business_id),
      invoiceId: globalId('Invoice', input.business_id, input.data.invoice_id),
      customerId: globalId('Customer', input.business_id, input.data.customer_id),
      currencyCode: input.data.currency_code,
      amount: input.data.amount,
      amountPaid: input.data.amount_paid,
      invoiceBalance: input.data.invoice_balance,
      remainingBalance: input.data.remaining_balance,
      issueDate: input.data.issue_date,
      dueDate: input.data.due_date,
      paidDate: input.data.paid_date,
      viewedAt: input.data.view_timestamp
    }
  }))
  .build();
