import {
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { PayhereClient } from '../lib/client';
import { spec } from '../spec';

const positiveId = z.number().int().positive();
const registration = z.object({
  secret: z.string().trim().min(1).max(1024).meta({
    title: 'Webhook shared secret',
    description: 'The webhook signing secret from your Payhere merchant admin.'
  }),
  companyId: positiveId.meta({
    title: 'Company ID',
    description: 'The companyId returned by get_company for your connection.'
  })
});
const families = {
  payment_activity: ['payment.success', 'payment.failed'],
  subscription_activity: ['subscription.created', 'subscription.cancelled']
} as const;
const eventType = z.enum(Object.values(families).flat());
const record = z.looseObject({ id: positiveId });
const delivery = z
  .object({
    event: eventType,
    payment: record.extend({ company_id: positiveId.nullish() }).optional(),
    subscription: record.optional(),
    customer: z.looseObject({}).nullish(),
    plan: z.looseObject({}).nullish()
  })
  .refine(value =>
    value.event.startsWith('payment.') ? !!value.payment : !!value.subscription
  );
const eventSchema = z.object({
  eventId: z.string(),
  eventType,
  resourceId: z.string(),
  payment: record.optional(),
  subscription: record.optional(),
  customer: z.looseObject({}).nullable(),
  plan: z.looseObject({}).nullable()
});
const matcher = (companyId: number) => ({ companyId });

export const billingEvents = triggerGroup(spec, {
  key: 'billing_events',
  name: 'Billing Events',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registration,
      fullConfigSchema: registration,
      async setup({ input: { webhookUrl } }) {
        return {
          webhookSetupDocument: [
            'Enter the webhook shared secret from your Payhere merchant admin and your company ID (run `get_company`). Finish this setup first; the URL rejects requests until then.',
            `In the Payhere merchant admin integration settings, set the webhook URL to \`${webhookUrl}\`.`
          ].join('\n\n'),
          partialWebhookRegistrationPayload: {}
        };
      },
      async finish({ input }) {
        return {
          webhookRegistrationPayload: parseWithServiceError(
            registration,
            input.userWebhookRegistrationPayload,
            'Enter the Payhere webhook shared secret and your numeric company ID.'
          )
        };
      }
    },
    async process(ctx) {
      const reject = (reason: string, status: number) => {
        const code = `payhere_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status });
      };
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      if (ctx.input.request.method !== 'POST') return reject('method_invalid', 405);
      const bytes = new Uint8Array(await ctx.input.request.arrayBuffer());
      const signature = ctx.input.request.headers.get('x-signature');
      if (
        !signature ||
        !verifyHmacSignature({
          secret: saved.data.secret,
          payload: bytes,
          signature,
          algorithm: 'sha1',
          digest: 'hex'
        })
      )
        return reject('signature_invalid', 401);
      let raw: unknown;
      try {
        raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      } catch {
        return reject('json_invalid', 400);
      }
      const parsed = delivery.safeParse(raw);
      if (!parsed.success) return reject('payload_unsupported', 200);
      const { event, payment, subscription, customer, plan } = parsed.data;
      if (payment?.company_id && payment.company_id !== saved.data.companyId)
        return reject('company_mismatch', 403);
      const resourceId = String((event.startsWith('payment.') ? payment : subscription)!.id);
      const eventId = `${event}:${resourceId}`;
      return {
        events: [
          {
            payload: {
              eventId,
              eventType: event,
              resourceId,
              payment: payment
                ? record.parse({ ...payment, secure_token: undefined })
                : undefined,
              subscription,
              customer: customer ?? null,
              plan: plan ?? null
            },
            idempotencyKey: eventId,
            matchers: [matcher(saved.data.companyId)]
          }
        ],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async ({ auth }) => [
    matcher((await new PayhereClient(auth).getCompany()).companyId)
  ])
  .build();

export const billingTriggers = Object.entries(families).map(([key, types]) =>
  SlateTrigger.create(spec, {
    key,
    name: key === 'payment_activity' ? 'Payment Activity' : 'Subscription Activity',
    description:
      key === 'payment_activity'
        ? 'A one-off or recurring payment succeeds or fails.'
        : 'A customer subscribes or a subscription is cancelled.'
  })
    .triggerGroup(billingEvents)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['eventType', 'resourceId'])
    .matches(payload =>
      types.some(type => type === eventSchema.safeParse(payload).data?.eventType)
    )
    .map(async ({ input }) => ({ type: input.eventType, id: input.eventId, output: input }))
    .build()
);
