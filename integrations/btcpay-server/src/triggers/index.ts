import { randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  SlateTrigger,
  seenEntryKey,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { BTCPayClient } from '../lib/client';
import { spec } from '../spec';

const invoiceTypes = [
  'InvoiceCreated',
  'InvoiceReceivedPayment',
  'InvoiceProcessing',
  'InvoiceExpired',
  'InvoiceSettled',
  'InvoiceInvalid',
  'InvoicePaymentSettled'
] as const;
const payoutTypes = ['PayoutCreated', 'PayoutApproved', 'PayoutUpdated'] as const;
const types: readonly string[] = [...invoiceTypes, ...payoutTypes];

const targetSchema = z.object({ storeId: z.string().min(1) });
const registrationSchema = targetSchema.extend({
  webhookId: z.string().min(1),
  secret: z.string().min(1)
});
const eventSchema = z.object({
  deliveryId: z.string().min(1),
  originalDeliveryId: z.string().nullish(),
  type: z.string(),
  timestamp: z.number(),
  storeId: z.string(),
  invoiceId: z.string().nullish(),
  payoutId: z.string().nullish(),
  pullPaymentId: z.string().nullish(),
  payoutState: z.string().nullish(),
  metadata: z.record(z.string(), z.unknown()).nullish(),
  manuallyMarked: z.boolean().nullish(),
  overPaid: z.boolean().nullish(),
  partiallyPaid: z.boolean().nullish(),
  afterExpiration: z.boolean().nullish(),
  paymentMethodId: z.string().nullish(),
  payment: z.record(z.string(), z.unknown()).nullish()
});

const targetIdentifier = (instanceUrl: string, storeId: string) =>
  JSON.stringify([instanceUrl.replace(/\/+$/, ''), storeId]);

export const storeEvents = triggerGroup(spec, {
  key: 'store_events',
  name: 'Store Events',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw createApiServiceError('Invalid BTCPay Server store page token.');
        const client = new BTCPayClient({ ...ctx.auth, ...ctx.config });
        const targets = [];
        for (const store of await client.getStores()) {
          const storeId = String(store.id);
          try {
            await client.getWebhooks(storeId);
          } catch (error) {
            if ([403, 404].includes(getUpstreamErrorStatus(error) ?? 0)) continue;
            throw error;
          }
          targets.push({
            name: String(store.name ?? storeId),
            webhookTargetIdentifier: targetIdentifier(ctx.config.instanceUrl, storeId),
            webhookTargetPayload: { storeId },
            metadata: { storeId },
            targetOwnership: 'multi_user' as const
          });
        }
        return { targets, nextPageToken: null };
      },
      webhookRegister: async ctx => {
        const { storeId } = parseTarget(ctx.input.webhookTargetPayload);
        if (
          ctx.input.webhookTargetIdentifier !==
          targetIdentifier(ctx.config.instanceUrl, storeId)
        )
          throw createApiServiceError('The BTCPay Server store target changed.');
        const client = new BTCPayClient({ ...ctx.auth, ...ctx.config });
        const secret = randomBytes(32).toString('hex');
        const created = await client.createWebhook(storeId, {
          url: ctx.input.webhookUrl,
          secret,
          enabled: true,
          authorizedEvents: { everything: false, specificEvents: [...types] }
        });
        const webhookId = z.string().min(1).safeParse(created.id);
        if (!webhookId.success || created.url !== ctx.input.webhookUrl) {
          if (webhookId.success) await client.deleteWebhook(storeId, webhookId.data);
          throw createApiServiceError('BTCPay Server did not create the requested webhook.');
        }
        return {
          webhookRegistrationIdentifier: webhookId.data,
          webhookRegistrationPayload: { storeId, webhookId: webhookId.data, secret }
        };
      },
      webhookUnregister: async ctx => {
        const saved = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
        if (!saved.success)
          throw createApiServiceError('Invalid saved BTCPay Server webhook registration.');
        const client = new BTCPayClient({ ...ctx.auth, ...ctx.config });
        try {
          await client.deleteWebhook(saved.data.storeId, saved.data.webhookId);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
        }
      }
    },
    process: async ctx => {
      const saved = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success)
        return skipWebhook('btcpay_webhook_registration_invalid', { status: 500 });
      const request = ctx.input.request;
      const raw = Buffer.from(await request.arrayBuffer());
      const signature = request.headers.get('btcpay-sig') ?? '';
      if (
        !signature.startsWith('sha256=') ||
        !verifyHmacSignature({
          signature: signature.slice(7),
          secret: saved.data.secret,
          payload: raw,
          digest: 'hex'
        })
      )
        return skipWebhook('btcpay_webhook_signature_invalid', { status: 401 });
      let body: unknown;
      try {
        body = JSON.parse(raw.toString('utf8'));
      } catch {
        return skipWebhook('btcpay_webhook_body_invalid', { status: 400 });
      }
      const event = eventSchema.safeParse(body);
      if (!event.success || !types.includes(event.data.type))
        return skipWebhook('btcpay_webhook_event_ignored', { status: 200 });
      if (event.data.storeId !== saved.data.storeId)
        return skipWebhook('btcpay_webhook_store_mismatch', { status: 403 });
      return {
        events: [
          {
            payload: event.data,
            idempotencyKey: event.data.originalDeliveryId ?? event.data.deliveryId,
            matchers: []
          }
        ],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async () => [])
  .build();

function parseTarget(payload: unknown) {
  const target = targetSchema.safeParse(payload);
  if (!target.success) throw createApiServiceError('Invalid BTCPay Server store target.');
  return target.data;
}

const base = { type: z.string(), storeId: z.string(), timestamp: z.number() };

const storeTrigger = <Shape extends z.ZodRawShape & typeof base>(d: {
  key: string;
  name: string;
  types: readonly string[];
  prefix: string;
  output: z.ZodObject<Shape>;
}) =>
  SlateTrigger.create(spec, { key: d.key, name: d.name })
    .triggerGroup(storeEvents)
    .input(eventSchema)
    .output(d.output)
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && d.types.includes(parsed.data.type);
    })
    .map(async ({ input }) => ({
      type: `${d.prefix}.${input.type
        .slice(d.prefix.length)
        .replace(/(?!^)([A-Z])/g, '_$1')
        .toLowerCase()}`,
      id: input.originalDeliveryId ?? input.deliveryId,
      output: d.output.parse(input)
    }))
    .build();

export const invoiceUpdated = storeTrigger({
  key: 'invoice_updated',
  name: 'Invoice Updated',
  types: invoiceTypes,
  prefix: 'invoice',
  output: z.object({
    ...base,
    invoiceId: z.string(),
    metadata: z.record(z.string(), z.unknown()).nullish(),
    manuallyMarked: z.boolean().nullish(),
    overPaid: z.boolean().nullish(),
    partiallyPaid: z.boolean().nullish(),
    afterExpiration: z.boolean().nullish(),
    paymentMethodId: z.string().nullish(),
    payment: z.record(z.string(), z.unknown()).nullish()
  })
});

export const payoutUpdated = storeTrigger({
  key: 'payout_updated',
  name: 'Payout Updated',
  types: payoutTypes,
  prefix: 'payout',
  output: z.object({
    ...base,
    payoutId: z.string(),
    pullPaymentId: z.string().nullish(),
    payoutState: z.string().nullish()
  })
});
