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
import { Client } from '../lib/client';
import { spec } from '../spec';

const types = ['sale', 'lead'] as const;
const eventSchema = z.object({
  event: z.enum(types),
  data: z.looseObject({
    transaction_id: z.string().min(1),
    created_at: z.string().nullish(),
    currency: z.string().nullish(),
    amount: z.number().nullish(),
    status: z.string().nullish(),
    buyer: z
      .looseObject({ email: z.string().nullish(), name: z.string().nullish() })
      .nullish(),
    products: z
      .array(z.looseObject({ id: z.string(), title: z.string().nullish() }))
      .nullish(),
    subscription: z.looseObject({ subscription_id: z.string().nullish() }).nullish()
  })
});
const output = z.object({
  transactionId: z.string(),
  createdAt: z.string().nullable(),
  buyerEmail: z.string().nullable(),
  buyerName: z.string().nullable(),
  amount: z.number().nullable(),
  currency: z.string().nullable(),
  status: z.string().nullable(),
  subscriptionId: z.string().nullable(),
  products: z.array(z.object({ productId: z.string(), title: z.string().nullable() }))
});
const registration = z.object({
  hooks: z.array(z.object({ url: z.string(), secret: z.string().min(1) })).min(1)
});

const accountIdentifier = async (client: Client) => {
  const account = await client.getMe();
  return { email: account.email, id: `zylvie:${seenEntryKey(account.email)}` };
};

const hookUrl = (webhookUrl: string, type: string) => {
  const url = new URL(webhookUrl);
  url.searchParams.set('zylvie_event', type);
  return url.toString();
};

const unsubscribe = async (client: Client, url: string) => {
  try {
    await client.unsubscribeWebhook(url);
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;
  }
};

export const storeEvents = triggerGroup(spec, {
  key: 'store_events',
  name: 'Store Events',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        const account = await accountIdentifier(new Client(ctx.auth));
        return {
          targets: [
            {
              name: account.email,
              webhookTargetIdentifier: account.id,
              webhookTargetPayload: {},
              metadata: {},
              targetOwnership: 'single_user'
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const client = new Client(ctx.auth);
        const account = await accountIdentifier(client);
        if (account.id !== ctx.input.webhookTargetIdentifier)
          throw createApiServiceError(
            'The Zylvie account does not match the selected target.'
          );
        const hooks: { url: string; secret: string }[] = [];
        try {
          // Zylvie keeps one workflow per URL, so each event gets its own URL.
          for (const type of types) {
            const url = hookUrl(ctx.input.webhookUrl, type);
            const created = await client.subscribeWebhook(type, url);
            hooks.push({ url, secret: created.signing_secret });
            if (created.trigger !== type)
              throw createApiServiceError('Zylvie did not create the requested webhook.');
          }
        } catch (error) {
          for (const hook of hooks) await unsubscribe(client, hook.url);
          throw error;
        }
        return {
          webhookRegistrationIdentifier: ctx.input.webhookUrl,
          webhookRegistrationPayload: { hooks }
        };
      },
      webhookUnregister: async ctx => {
        const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
        if (!saved.success)
          throw createApiServiceError('Invalid saved Zylvie webhook registration.');
        const client = new Client(ctx.auth);
        for (const hook of saved.data.hooks) await unsubscribe(client, hook.url);
      }
    },
    process: async ctx => {
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success)
        return skipWebhook('zylvie_webhook_registration_invalid', { status: 500 });
      const request = ctx.input.request;
      if (request.method !== 'POST')
        return skipWebhook('zylvie_webhook_method_invalid', { status: 405 });
      const signature = request.headers.get('zylvie-signature') ?? '';
      const raw = Buffer.from(await request.arrayBuffer());
      if (
        !saved.data.hooks.some(hook =>
          verifyHmacSignature({
            signature,
            secret: hook.secret,
            payload: raw,
            algorithm: 'sha1',
            digest: 'hex'
          })
        )
      )
        return skipWebhook('zylvie_webhook_signature_invalid', { status: 401 });
      let body: unknown;
      try {
        body = JSON.parse(raw.toString('utf8'));
      } catch {
        return skipWebhook('zylvie_webhook_body_invalid', { status: 400 });
      }
      const parsed = eventSchema.safeParse(body);
      if (!parsed.success) return skipWebhook('zylvie_webhook_event_unsupported');
      // License keys unlock the purchased product on their own.
      const { data } = parsed.data;
      if (data.license_keys !== undefined) {
        data.license_keys = z
          .array(z.looseObject({}))
          .safeParse(data.license_keys)
          .data?.map(license => ({ ...license, key: undefined }));
      }
      return {
        events: [
          {
            payload: parsed.data,
            idempotencyKey: `${parsed.data.event}:${parsed.data.data.transaction_id}`,
            matchers: []
          }
        ],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async () => [])
  .build();

export const [newSale, newLead] = (
  [
    { type: 'sale', key: 'new_sale', name: 'New Sale' },
    { type: 'lead', key: 'new_lead', name: 'New Lead' }
  ] as const
).map(({ type, key, name }) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(storeEvents)
    .input(eventSchema)
    .output(output)
    .eventAttributes(['currency', 'status'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.event === type;
    })
    .map(async ({ input }) => ({
      type: `${input.event}.created`,
      id: input.data.transaction_id,
      output: {
        transactionId: input.data.transaction_id,
        createdAt: input.data.created_at ?? null,
        buyerEmail: input.data.buyer?.email ?? null,
        buyerName: input.data.buyer?.name ?? null,
        amount: input.data.amount ?? null,
        currency: input.data.currency ?? null,
        status: input.data.status ?? null,
        subscriptionId: input.data.subscription?.subscription_id ?? null,
        products: (input.data.products ?? []).map(product => ({
          productId: product.id,
          title: product.title ?? null
        }))
      }
    }))
    .build()
);
