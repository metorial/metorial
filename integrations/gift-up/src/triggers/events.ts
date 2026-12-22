import { Buffer } from 'node:buffer';
import { randomBytes } from 'node:crypto';
import {
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const types = ['OrderCreated', 'GiftCardRedeemed'] as const;
const registration = z.object({ secret: z.string().min(1) });
const idSchema = z.object({ id: z.string().min(1) });
const nullableText = z.string().nullish();
const nullableNumber = z.number().nullish();
const orderBody = z.object({
  id: z.string().min(1),
  orderNumber: z.union([z.string(), z.number()]).nullish(),
  createdOn: nullableText,
  purchaserEmail: nullableText,
  purchaserName: nullableText,
  currency: nullableText,
  revenue: nullableNumber,
  source: nullableText
});
const redemptionBody = z.object({
  code: z.string().min(1),
  title: nullableText,
  recipientEmail: nullableText,
  remainingValue: nullableNumber,
  remainingUnits: nullableNumber,
  redeemedBy: nullableText,
  redeemedByEmail: nullableText,
  redeemedAmount: nullableNumber,
  unitsRedeemed: nullableNumber,
  occurredOn: z.string().min(1)
});
const orderEvent = orderBody.extend({ eventType: z.literal('OrderCreated') });
const redemptionEvent = redemptionBody.extend({ eventType: z.literal('GiftCardRedeemed') });
const eventSchema = z.discriminatedUnion('eventType', [orderEvent, redemptionEvent]);

const getCompanyId = async (client: Client) =>
  parseWithServiceError(
    idSchema,
    await client.getCompany(),
    'Gift Up! returned no company identity.'
  ).id.toLowerCase();

export const storeEvents = triggerGroup(spec, {
  key: 'store_events',
  name: 'Gift Card Store Events',
  eventSchema
})
  .webhook({
    // Gift Up! tests the URL while a webhook is being added, before an automatic registration
    // could accept requests, so a person adds the webhooks once the endpoint is live.
    manualRegistration: {
      userConfigSchema: z.object({}),
      fullConfigSchema: registration,
      async setup({ input }) {
        const secret = randomBytes(32).toString('hex');
        return {
          webhookSetupDocument: [
            '1. Finish this setup first. Gift Up! tests the URL while you add a webhook.',
            '2. In Gift Up!, open [Integrations > API > Webhooks](https://giftup.app/integrations/api/webhooks).',
            `3. Add a webhook for **Order created** with the URL \`${input.webhookUrl}\` and the secret \`${secret}\`.`,
            '4. Add a second webhook for **Gift card redeemed** with the same URL and secret.',
            '5. Choose test or live data for both webhooks to match the data you want to receive.'
          ].join('\n\n'),
          partialWebhookRegistrationPayload: { secret }
        };
      },
      async finish({ input }) {
        return {
          webhookRegistrationPayload: parseWithServiceError(
            registration,
            input.partialWebhookRegistrationPayload,
            'The Gift Up! webhook setup is incomplete. Start the setup again.'
          )
        };
      }
    },
    process: async ctx => {
      const { request } = ctx.input;
      if (request.method !== 'POST')
        return skipWebhook('gift_up_webhook_method_invalid', { status: 405 });
      const raw = Buffer.from(await request.arrayBuffer());
      let body: unknown;
      try {
        body = JSON.parse(raw.toString('utf8'));
      } catch {
        return skipWebhook('gift_up_webhook_body_invalid', { status: 400 });
      }
      // Gift Up! tests the URL with this body before it creates a subscription.
      if (z.strictObject({ test: z.literal(true) }).safeParse(body).success)
        return { events: [], response: { status: 200 } };
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success)
        return skipWebhook('gift_up_webhook_registration_invalid', { status: 500 });
      const match = /^t=(\d+),\s*sha256=([a-f0-9]{64})$/i.exec(
        request.headers.get('x-request-signature-sha-256') ?? ''
      );
      if (
        !match ||
        !verifyHmacSignature({
          secret: saved.data.secret,
          payload: Buffer.concat([raw, Buffer.from(match[1]!)]),
          signature: match[2]!.toLowerCase(),
          digest: 'hex'
        })
      )
        return skipWebhook('gift_up_webhook_signature_invalid', { status: 401 });
      const envelope = z
        .object({ eventType: z.string(), companyId: z.string() })
        .safeParse(body);
      if (!envelope.success)
        return skipWebhook('gift_up_webhook_body_invalid', { status: 400 });
      if (!types.some(type => type === envelope.data.eventType))
        return skipWebhook('gift_up_webhook_event_unsupported', { status: 200 });
      const parsed = eventSchema.safeParse(body);
      if (!parsed.success) return skipWebhook('gift_up_webhook_body_invalid', { status: 400 });
      const event = parsed.data;
      return {
        events: [
          {
            payload: event,
            idempotencyKey:
              event.eventType === 'OrderCreated'
                ? `order:${event.id}`
                : `redemption:${event.code}:${event.occurredOn}`,
            matchers: [{ companyId: envelope.data.companyId.toLowerCase() }]
          }
        ],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async ({ auth }) => [
    { companyId: await getCompanyId(new Client({ token: auth.token })) }
  ])
  .build();

export const orderCreated = SlateTrigger.create(spec, {
  key: 'order_created',
  name: 'Gift Card Order Created'
})
  .triggerGroup(storeEvents)
  .input(orderEvent)
  .output(orderBody.omit({ id: true }).extend({ orderId: z.string() }))
  .eventAttributes(['orderId'])
  .matches(payload => orderEvent.safeParse(payload).success)
  .map(async ({ input: { eventType, id, ...order } }) => ({
    type: 'order.created',
    id: `order:${id}`,
    output: { ...order, orderId: id }
  }))
  .build();

export const giftCardRedeemed = SlateTrigger.create(spec, {
  key: 'gift_card_redeemed',
  name: 'Gift Card Redeemed'
})
  .triggerGroup(storeEvents)
  .input(redemptionEvent)
  .output(redemptionBody)
  .eventAttributes(['code'])
  .matches(payload => redemptionEvent.safeParse(payload).success)
  .map(async ({ input: { eventType, ...redemption } }) => ({
    type: 'gift_card.redeemed',
    id: `redemption:${redemption.code}:${redemption.occurredOn}`,
    output: redemption
  }))
  .build();
