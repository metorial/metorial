import { Buffer } from 'node:buffer';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { createGoodyClient } from '../lib/client';
import { spec } from '../spec';

const recipientTypes = [
  'order.gift_opened',
  'order.gift_accepted',
  'order.thank_you_note_added'
] as const;
const fulfillmentTypes = [
  'order.shipped',
  'order.delivered',
  'order.canceled',
  'order.refunded'
] as const;
const types = [...recipientTypes, ...fulfillmentTypes];
const registration = z.object({
  signingSecret: z
    .string()
    .regex(/^whsec_[A-Za-z0-9+/=]+$/)
    .describe('The Signing Secret shown on the Goody webhook configuration page.')
});
const envelope = z.object({
  event_type: z.string(),
  event_id: z.string().nullish(),
  data: z.object({
    id: z.string().min(1),
    workspace_id: z.string().min(1).nullish(),
    status: z.string().nullish(),
    order_batch_id: z.string().nullish(),
    reference_id: z.string().nullish(),
    recipient_first_name: z.string().nullish(),
    recipient_last_name: z.string().nullish(),
    recipient_email: z.string().nullish(),
    thank_you_note: z.string().nullish(),
    shipments: z.array(z.unknown()).nullish()
  })
});
const eventSchema = z.object({
  eventId: z.string(),
  eventType: z.enum(types),
  orderId: z.string(),
  orderBatchId: z.string().nullable(),
  workspaceId: z.string(),
  status: z.string().nullable(),
  referenceId: z.string().nullable(),
  recipientFirstName: z.string().nullable(),
  recipientLastName: z.string().nullable(),
  recipientEmail: z.string().nullable(),
  thankYouNote: z.string().nullable(),
  shipments: z.array(z.unknown())
});
const workspaces = z.object({ data: z.array(z.object({ id: z.string().min(1) })) });

export const orderEvents = triggerGroup(spec, {
  key: 'order_events',
  name: 'Gift Order Events',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registration,
      fullConfigSchema: registration,
      async setup({ input }) {
        return {
          partialWebhookRegistrationPayload: {},
          webhookSetupDocument: [
            // Each API has its own webhook page: https://developer.ongoody.com/automation-api/webhooks
            // and https://developer.ongoody.com/commerce-api/webhooks
            '1. As a Goody organization admin, open **Organization** and go to the webhooks of the API your key belongs to: **Automation API** for an Automation API key, or **Commerce API → your app** for a Commerce API key.',
            `2. Add an endpoint with the URL \`${input.webhookUrl}\` and subscribe to the order events you need.`,
            '3. Copy the endpoint **Signing Secret** (starts with `whsec_`) and submit it here.',
            'Use the webhook of the same environment (production or sandbox) as the connection.'
          ].join('\n\n')
        };
      },
      async finish({ input }) {
        return {
          webhookRegistrationPayload: parseWithServiceError(
            registration,
            input.userWebhookRegistrationPayload,
            'Enter the Signing Secret of the Goody webhook endpoint.'
          )
        };
      }
    },
    async process(ctx) {
      const { request } = ctx.input;
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success)
        return skipWebhook('goody_webhook_registration_invalid', { status: 500 });
      if (request.method !== 'POST')
        return skipWebhook('goody_webhook_method_invalid', { status: 405 });
      const id = request.headers.get('svix-id') ?? '';
      const timestamp = request.headers.get('svix-timestamp') ?? '';
      const signatures = (request.headers.get('svix-signature') ?? '').split(/\s+/);
      if (!id || !/^\d{1,12}$/.test(timestamp))
        return skipWebhook('goody_webhook_signature_invalid', { status: 401 });
      if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300)
        return skipWebhook('goody_webhook_signature_stale', { status: 401 });
      const raw = Buffer.from(await request.arrayBuffer());
      const payload = Buffer.concat([Buffer.from(`${id}.${timestamp}.`), raw]);
      const secret = Buffer.from(saved.data.signingSecret.slice(6), 'base64');
      if (
        !signatures.some(signature =>
          verifyHmacSignature({
            secret,
            payload,
            signature,
            digest: 'base64',
            prefix: 'v1,'
          })
        )
      )
        return skipWebhook('goody_webhook_signature_invalid', { status: 401 });
      let body: unknown;
      try {
        body = JSON.parse(raw.toString('utf8'));
      } catch {
        return skipWebhook('goody_webhook_body_invalid', { status: 400 });
      }
      const eventType = z.object({ event_type: z.string() }).safeParse(body);
      if (!eventType.success)
        return skipWebhook('goody_webhook_body_invalid', { status: 400 });
      const type = types.find(candidate => candidate === eventType.data.event_type);
      if (!type) return skipWebhook('goody_webhook_event_unsupported', { status: 200 });
      const parsed = envelope.safeParse(body);
      if (!parsed.success) return skipWebhook('goody_webhook_body_invalid', { status: 400 });
      const order = parsed.data.data;
      // Events are routed by workspace, and Goody allows orders without one.
      if (!order.workspace_id)
        return skipWebhook('goody_webhook_workspace_missing', { status: 200 });
      const eventId = parsed.data.event_id ?? id;
      return {
        events: [
          {
            payload: {
              eventId,
              eventType: type,
              orderId: order.id,
              orderBatchId: order.order_batch_id ?? null,
              workspaceId: order.workspace_id,
              status: order.status ?? null,
              referenceId: order.reference_id ?? null,
              recipientFirstName: order.recipient_first_name ?? null,
              recipientLastName: order.recipient_last_name ?? null,
              recipientEmail: order.recipient_email ?? null,
              thankYouNote: order.thank_you_note ?? null,
              shipments: order.shipments ?? []
            },
            idempotencyKey: eventId,
            matchers: [{ workspaceId: order.workspace_id }]
          }
        ],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async ctx => {
    const result = workspaces.safeParse(await createGoodyClient(ctx).listWorkspaces());
    if (!result.success)
      throw createApiServiceError('Goody returned an invalid workspace list.');
    return result.data.data.map(workspace => ({ workspaceId: workspace.id }));
  })
  .build();

const definition = (key: string, name: string, accepted: readonly string[]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(orderEvents)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['eventType', 'orderId'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && accepted.includes(parsed.data.eventType);
    })
    .map(async ({ input }) => ({ type: input.eventType, id: input.eventId, output: input }))
    .build();

export const orderTriggers = [
  definition('gift_recipient_responded', 'Gift Recipient Responded', recipientTypes),
  definition('gift_fulfillment_updated', 'Gift Fulfillment Updated', fulfillmentTypes)
];
