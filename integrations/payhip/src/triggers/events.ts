import { createHash, randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { spec } from '../spec';

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const userConfig = z.object({
  apiKey: z.string().trim().min(1).meta({
    title: 'Payhip API key',
    description: 'The account API key from Settings > Developer.'
  })
});
const hex = z.string().regex(/^[a-f0-9]{64}$/);
const registration = z.object({ signature: hex, secret: hex });
const tokenParam = 'receiver_token';
const families = {
  sale_activity: ['paid', 'refunded'],
  subscription_activity: ['subscription.created', 'subscription.deleted']
} as const;
const eventType = z.enum(Object.values(families).flat());
const text = z.union([z.string(), z.number()]).transform(String);
const delivery = z
  .looseObject({
    type: eventType,
    id: text.optional(),
    subscription_id: text.optional(),
    amount_refunded: z.number().nullish()
  })
  .refine(value =>
    value.type.startsWith('subscription.') ? !!value.subscription_id : !!value.id
  );
const eventSchema = z.object({
  eventId: z.string(),
  eventType,
  resourceId: z.string(),
  data: z.record(z.string(), z.unknown())
});
const matcher = (signature: string) => ({ account: sha256(signature) });

export const storeEvents = triggerGroup(spec, {
  key: 'store_events',
  name: 'Store Events',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: userConfig,
      fullConfigSchema: registration,
      async setup({ input: { webhookUrl } }) {
        const secret = randomBytes(32).toString('hex');
        const url = new URL(webhookUrl);
        url.searchParams.set(tokenParam, secret);
        return {
          webhookSetupDocument: [
            'Enter your Payhip API key from **Settings > Developer** and finish this setup first; the URL rejects requests until then.',
            `In **Settings > Developer**, add \`${url.href}\` as a webhook endpoint and select the events you want to receive. Paste the full URL unchanged, including everything after the question mark, and keep it private.`,
            'After replacing your Payhip API key, run this webhook setup again.'
          ].join('\n\n'),
          partialWebhookRegistrationPayload: { secret }
        };
      },
      async finish({ input }) {
        const { apiKey } = parseWithServiceError(
          userConfig,
          input.userWebhookRegistrationPayload,
          'Enter your Payhip API key.'
        );
        const saved = registration.safeParse({
          ...input.partialWebhookRegistrationPayload,
          signature: sha256(apiKey)
        });
        if (!saved.success) throw createApiServiceError('Restart the Payhip webhook setup.');
        return { webhookRegistrationPayload: saved.data };
      }
    },
    async process(ctx) {
      const reject = (reason: string, status: number) => {
        const code = `payhip_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status });
      };
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      if (ctx.input.request.method !== 'POST') return reject('method_invalid', 405);
      // Payhip does not sign the body, so the private receive URL authenticates it.
      const token = new URL(ctx.input.request.url).searchParams.get(tokenParam);
      if (!token || !timingSafeStringEqual(saved.data.secret, token))
        return reject('secret_invalid', 401);
      let raw: unknown;
      try {
        raw = await ctx.input.request.json();
      } catch {
        return reject('json_invalid', 400);
      }
      const signed = z.looseObject({ signature: z.string() }).safeParse(raw);
      if (
        !signed.success ||
        !timingSafeStringEqual(saved.data.signature, signed.data.signature)
      )
        return reject('signature_invalid', 401);
      const { signature: _signature, ip_address: _ip, ...data } = signed.data;
      const parsed = delivery.safeParse(data);
      if (!parsed.success) return reject('payload_unsupported', 200);
      const { type, id, subscription_id, amount_refunded } = parsed.data;
      const resourceId = (type.startsWith('subscription.') ? subscription_id : id)!;
      const eventId = [type, resourceId, amount_refunded ?? ''].join(':');
      return {
        events: [
          {
            payload: { eventId, eventType: type, resourceId, data },
            idempotencyKey: eventId,
            matchers: [matcher(saved.data.signature)]
          }
        ],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async ({ auth }) => [matcher(sha256(auth.token.trim()))])
  .build();

export const storeTriggers = Object.entries(families).map(([key, types]) =>
  SlateTrigger.create(spec, {
    key,
    name: key === 'sale_activity' ? 'Sale Activity' : 'Subscription Activity',
    description:
      key === 'sale_activity'
        ? 'A customer is charged or a payment is refunded.'
        : 'A subscription starts or is canceled.'
  })
    .triggerGroup(storeEvents)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['eventType', 'resourceId'])
    .matches(payload =>
      types.some(type => type === eventSchema.safeParse(payload).data?.eventType)
    )
    .map(async ({ input }) => ({ type: input.eventType, id: input.eventId, output: input }))
    .build()
);
