import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { spec } from '../spec';

const registration = z.object({
  secretKey: z.string().trim().min(1).describe('The Plisio secret key from your API settings.')
});
const value = z.union([z.string(), z.number()]).nullish();
const eventSchema = z
  .object({
    txn_id: z.string().min(1),
    status: z.string().min(1),
    amount: value,
    currency: value,
    order_number: value,
    order_name: value,
    confirmations: value,
    source_currency: value,
    source_amount: value,
    invoice_total_sum: value
  })
  .passthrough();

const matcher = (secretKey: string) => ({
  keyFingerprint: createHash('sha256').update(secretKey).digest('hex')
});

const reject = (reason: string, status: number) =>
  skipWebhook(`plisio_webhook_${reason}`, {
    status,
    ...(status === 405 ? { headers: { Allow: 'POST' } } : {})
  });

export const paymentEvents = triggerGroup(spec, {
  key: 'payment_events',
  name: 'Payment Events',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registration,
      fullConfigSchema: registration,
      async setup({ input }) {
        const url = new URL(input.webhookUrl);
        url.searchParams.set('json', 'true');
        return {
          webhookSetupDocument: [
            `1. In Plisio, open your API settings and set **Status URL** to \`${url.href}\`. Keep the \`json=true\` parameter.`,
            '2. Copy the secret key from the same page and enter it below. Use the same key as the connection.',
            '3. Invoices created with their own callback URL are sent there instead of the Status URL.',
            '4. After replacing the secret key, run this webhook setup again.'
          ].join('\n\n'),
          partialWebhookRegistrationPayload: {}
        };
      },
      async finish({ input }) {
        if (!input.webhookUrl.startsWith('https://'))
          throw createApiServiceError('Use an HTTPS destination for Plisio callbacks.');
        return {
          webhookRegistrationPayload: parseWithServiceError(
            registration,
            input.userWebhookRegistrationPayload,
            'Enter your Plisio secret key.'
          )
        };
      }
    },
    async process(ctx) {
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST') return reject('method_invalid', 405);
      let body: unknown;
      try {
        body = JSON.parse(await request.text());
      } catch {
        return reject('body_invalid', 400);
      }
      const signed = z.object({ verify_hash: z.string() }).passthrough().safeParse(body);
      if (!signed.success) return reject('signature_invalid', 401);
      // Plisio signs the JSON of the callback without verify_hash, keeping the field order.
      const { verify_hash, ...data } = body as Record<string, unknown>;
      if (
        !verifyHmacSignature({
          secret: saved.data.secretKey,
          signature: signed.data.verify_hash,
          payload: JSON.stringify(data),
          algorithm: 'sha1',
          digest: 'hex'
        })
      )
        return reject('signature_invalid', 401);
      const parsed = eventSchema.safeParse(data);
      if (!parsed.success) return reject('event_unsupported', 200);
      return {
        events: [
          {
            payload: parsed.data,
            idempotencyKey: `${parsed.data.txn_id}:${parsed.data.status}`,
            matchers: [matcher(saved.data.secretKey)]
          }
        ],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async ({ auth }) => [matcher(auth.token.trim())])
  .build();

const text = (input: string | number | null | undefined) =>
  input === null || input === undefined || input === '' ? undefined : String(input);

export const paymentStatusUpdated = SlateTrigger.create(spec, {
  key: 'payment_status_updated',
  name: 'Payment Status Updated',
  description:
    'A cryptocurrency payment changed status, for example pending, completed, mismatch, expired, or error.'
})
  .triggerGroup(paymentEvents)
  .input(eventSchema)
  .output(
    z.object({
      transactionId: z.string(),
      status: z.string(),
      amount: z.string().optional(),
      currency: z.string().optional(),
      orderNumber: z.string().optional(),
      orderName: z.string().optional(),
      confirmations: z.string().optional(),
      sourceCurrency: z.string().optional(),
      sourceAmount: z.string().optional(),
      invoiceTotalSum: z.string().optional()
    })
  )
  .eventAttributes(['transactionId', 'status'])
  .matches(event => eventSchema.safeParse(event).success)
  .map(async ({ input }) => ({
    type: `payment.${input.status.replace(/\s+/g, '_')}`,
    id: `${input.txn_id}:${input.status}`,
    output: {
      transactionId: input.txn_id,
      status: input.status,
      amount: text(input.amount),
      currency: text(input.currency),
      orderNumber: text(input.order_number),
      orderName: text(input.order_name),
      confirmations: text(input.confirmations),
      sourceCurrency: text(input.source_currency),
      sourceAmount: text(input.source_amount),
      invoiceTotalSum: text(input.invoice_total_sum)
    }
  }))
  .build();
