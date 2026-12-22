import { createHash } from 'node:crypto';
import {
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { spec } from '../spec';

const families = [
  ['order_activity', 'Order Activity', ['order.created', 'order.updated']],
  [
    'product_activity',
    'Product Activity',
    ['product.created', 'product.updated', 'product.deleted']
  ],
  [
    'customer_activity',
    'Customer Activity',
    ['customer.created', 'customer.updated', 'customer.deleted']
  ],
  [
    'subscriber_activity',
    'Subscriber Activity',
    ['subscriber.created', 'subscriber.updated', 'subscriber.deleted']
  ]
] as const;
const eventType = z.enum(families.flatMap(([, , types]) => [...types]));
const store = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
const registration = z.object({
  store: store.describe('Store subdomain, exactly as entered on the CloudCart connection.'),
  subscriptions: z
    .array(
      z.object({
        type: eventType,
        secret: z
          .string()
          .min(16)
          .max(512)
          .describe(
            'The dedicated signing secret for this webhook. Do not enter a REST API key.'
          )
      })
    )
    .min(1)
    .max(20)
    .refine(
      rows =>
        new Set(rows.map(row => row.secret)).size === rows.length &&
        new Set(rows.map(row => row.type)).size === rows.length,
      { message: 'Use each event and each signing secret only once.' }
    )
});
const data = z.looseObject({ id: z.union([z.number().safe(), z.string().min(1).max(128)]) });
const output = z.object({
  eventId: z.string(),
  eventType,
  store,
  resourceId: z.string(),
  data
});
const matcher = (store: string) => ({ store });

export const activity = triggerGroup(spec, {
  key: 'activity',
  name: 'CloudCart Activity',
  eventSchema: output
})
  .routingMatchers(async ({ config }) => [
    matcher(parseWithServiceError(store, config.domain, 'Enter a CloudCart store subdomain.'))
  ])
  .webhook({
    manualRegistration: {
      userConfigSchema: registration,
      fullConfigSchema: registration,
      async setup({ input: { webhookUrl } }) {
        return {
          webhookSetupDocument: [
            'This setup requires a CloudCart store that supports signed webhooks. An API-key-only webhook cannot be used.',
            'Enter the connected store subdomain and one unique webhook signing secret for each event you want. Use these same secrets in CloudCart.',
            'Complete this setup before creating or testing any webhook; the URL rejects requests until setup is complete.',
            `In **Settings → Webhooks**, configure one signed webhook per selected event using \`${webhookUrl}\`. For order events, enable **Use new hook structure**.`,
            'Do not reuse a secret on another webhook or store. Remove the webhooks in CloudCart when you stop using them.'
          ].join('\n\n'),
          partialWebhookRegistrationPayload: {}
        };
      },
      async finish({ input }) {
        return {
          webhookRegistrationPayload: parseWithServiceError(
            registration,
            input.userWebhookRegistrationPayload,
            'Enter your CloudCart store and a different signing secret for each selected event.'
          )
        };
      }
    },
    async process(ctx) {
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `cloudcart_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers });
      };
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('invalid_registration', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST') return reject('invalid_method', 405, { Allow: 'POST' });
      const signature = request.headers.get('x-cloudcart-signature');
      if (!signature || !/^[a-f0-9]{64}$/.test(signature))
        return reject('invalid_signature', 401);
      const bytes = new Uint8Array(await request.arrayBuffer());
      const hook = saved.data.subscriptions.find(({ secret }) =>
        verifyHmacSignature({ secret, signature, digest: 'hex', payload: bytes })
      );
      if (!hook) return reject('invalid_signature', 401);
      let raw: unknown;
      try {
        raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      } catch {
        return reject('invalid_json', 200);
      }
      const body = data.safeParse(raw);
      if (!body.success) return reject('invalid_payload', 200);
      // REST webhooks are bare model snapshots. The secret identifies the store
      // and event; a model's modification date is not a delivery timestamp
      // (notably for deletes). Include the signed body's digest for redelivery.
      const { type } = hook;
      const { store } = saved.data;
      const resourceId = String(body.data.id);
      const digest = createHash('sha256').update(bytes).digest('hex');
      const eventId = JSON.stringify([store, type, resourceId, digest]);
      return {
        events: [
          {
            payload: { eventId, eventType: type, store, resourceId, data: body.data },
            idempotencyKey: eventId,
            matchers: [matcher(store)]
          }
        ],
        response: { status: 200 }
      };
    }
  })
  .build();

export const activityTriggers = families.map(([key, name, types]) => {
  const family = output.extend({ eventType: z.enum(types) });
  return SlateTrigger.create(spec, { key, name })
    .triggerGroup(activity)
    .input(family)
    .output(family)
    .eventAttributes(['store', 'eventType', 'resourceId'])
    .matches(payload => family.safeParse(payload).success)
    .map(async ({ input }) => ({ type: input.eventType, id: input.eventId, output: input }))
    .build();
});
