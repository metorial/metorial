import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { AppClient } from '../lib/client';
import { spec } from '../spec';

const regionSchema = z.enum(['us', 'eu']);
const endpointSchema = z.url({ protocol: /^https$/ }).refine(value => {
  const url = new URL(value);
  return !url.username && !url.password && !url.hash;
});
const hookId = z.number().int().positive();
const userConfig = z.object({
  region: regionSchema.describe('Data region of the Customer.io workspace.'),
  webhookId: hookId.describe('Reporting webhook ID from the App API list response.'),
  signingKey: z
    .string()
    .min(1)
    .max(512)
    .describe('Signing key shown for this reporting webhook.')
});
const fullConfig = userConfig.extend({ endpoint: endpointSchema });
const envelope = z.object({
  object_type: z.string(),
  metric: z.string(),
  event_id: z.string().min(1),
  timestamp: z.number().int().nonnegative(),
  data: z.object({}).loose()
});
const output = z.object({
  eventId: z.string(),
  deliveryId: z.string(),
  metric: z.enum(['sent', 'delivered']),
  timestamp: z.number().int(),
  campaignId: z.number().int().nullish(),
  actionId: z.number().int().nullish(),
  identifiers: z.record(z.string(), z.union([z.string(), z.number(), z.null()])).nullish()
});
const eventSchema = output.extend({
  routingId: z.string(),
  recipient: z.string().nullish()
});
const fields = z.object({
  delivery_id: z.string().min(1),
  campaign_id: output.shape.campaignId,
  action_id: output.shape.actionId,
  identifiers: output.shape.identifiers,
  recipient: eventSchema.shape.recipient
});
// Including the exact endpoint prevents shared/numerically colliding provider IDs
// from routing to another webhook. Keep the receiver URL out of event data.
const matcher = (region: string, webhookId: number, endpoint: string) => ({
  routingId: createHash('sha256')
    .update(JSON.stringify([region, webhookId, endpoint]))
    .digest('hex')
});
const failure = createApiServiceError;
const eventKey = (event: z.infer<typeof eventSchema>) => `${event.routingId}:${event.eventId}`;

export const emailReporting = triggerGroup(spec, {
  key: 'email_reporting',
  name: 'Email Delivery Reporting',
  description: 'Receives send and delivery events from a Customer.io reporting webhook.',
  eventSchema
})
  .routingMatchers(async ({ auth, config }) => {
    const list = z
      .object({
        reporting_webhooks: z.array(z.object({ id: hookId, endpoint: z.string() }))
      })
      .safeParse(
        await new AppClient({
          token: auth.token,
          region: config.region
        }).listReportingWebhooks()
      );
    if (!list.success) throw failure('Invalid Customer.io reporting webhook list.');
    const hooks = list.data.reporting_webhooks.filter(
      hook => endpointSchema.safeParse(hook.endpoint).success
    );
    if (!hooks.length) {
      throw failure(
        'No HTTPS Customer.io reporting webhook was found. Check the workspace and region, save the reporting webhook with the exact receiver URL, then unlink and relink the callback connection.',
        { reason: 'customerio_reporting_webhook_missing' }
      );
    }
    // Discovery has no selected registration; only exact routing IDs can match deliveries.
    return hooks.map(hook => matcher(config.region, hook.id, hook.endpoint));
  })
  .webhook({
    manualRegistration: {
      userConfigSchema: userConfig,
      fullConfigSchema: fullConfig,
      setup: async ({ input }) => {
        const endpoint = endpointSchema.safeParse(input.webhookUrl);
        if (!endpoint.success)
          throw failure('An HTTPS reporting webhook endpoint is required.');
        return {
          webhookSetupDocument: [
            '1. Before linking the callback connection, [create a disabled reporting webhook](https://docs.customer.io/integrations/api/app/createwebhook/) with `disabled: true` and `with_content: false`.',
            `2. Set its endpoint exactly to ${endpoint.data} and select \`email_sent\` and \`email_delivered\`. Confirm that [List reporting webhooks](https://docs.customer.io/integrations/api/app/listwebhooks/) shows that exact URL and ID using the same workspace credentials and region you will link.`,
            '3. In **Integrations → Reporting Webhooks**, copy this webhook’s individual signing key. Save the region, ID, and key here before testing.',
            '4. Link the callback connection to the completed setup. A connection uses one receiver per trigger group. If it was linked before the webhook was saved, or if you replace the webhook or change its URL, unlink and relink after updating setup so the new webhook is picked up.',
            '5. Enable the reporting webhook and generate a new email event. Confirm the trigger received it; a successful HTTP response alone does not confirm delivery. Customer.io requires a 2xx response within 4 seconds.'
          ].join('\n\n'),
          partialWebhookRegistrationPayload: { endpoint: endpoint.data }
        };
      },
      finish: async ({ input }) => {
        const saved = fullConfig.safeParse({
          ...input.userWebhookRegistrationPayload,
          ...input.partialWebhookRegistrationPayload
        });
        if (!saved.success)
          throw failure(
            'Provide the reporting webhook ID, signing key, and workspace region.'
          );
        return { webhookRegistrationPayload: saved.data };
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn({ message: 'Ignored Customer.io reporting webhook', reason });
        return skipWebhook(`customerio_webhook_${reason}`, { status, headers, body: '' });
      };
      const saved = fullConfig.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('invalid_registration', 500);
      if (request.method !== 'POST')
        return reject('method_not_allowed', 405, { Allow: 'POST' });
      const ts = request.headers.get('x-cio-timestamp');
      const signature = request.headers.get('x-cio-signature');
      if (
        !ts ||
        !/^[1-9]\d{0,10}$/.test(ts) ||
        !signature ||
        !/^[a-f0-9]{64}$/i.test(signature)
      ) {
        return reject('invalid_signature_headers', 401);
      }
      if (Math.abs(Date.now() / 1000 - Number(ts)) > 300)
        return reject('stale_signature', 401);
      const bytes = Buffer.from(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: saved.data.signingKey,
          payload: Buffer.concat([Buffer.from(`v0:${ts}:`), bytes]),
          signature: signature.toLowerCase(),
          digest: 'hex'
        })
      )
        return reject('invalid_signature', 401);
      let raw: unknown;
      try {
        raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      } catch {
        return reject('invalid_json', 400);
      }
      const event = envelope.safeParse(raw);
      if (!event.success) return reject('invalid_envelope', 400);
      const { object_type, metric, timestamp, event_id, data } = event.data;
      if (object_type !== 'email' || (metric !== 'sent' && metric !== 'delivered')) {
        return reject('unsupported_event', 200);
      }
      const details = fields.safeParse(data);
      if (!details.success) return reject('invalid_email_event', 400);
      const { region, webhookId, endpoint } = saved.data;
      const route = matcher(region, webhookId, endpoint);
      const payload: z.infer<typeof eventSchema> = {
        ...route,
        eventId: event_id,
        deliveryId: details.data.delivery_id,
        metric,
        timestamp,
        campaignId: details.data.campaign_id,
        actionId: details.data.action_id,
        identifiers: details.data.identifiers,
        recipient: details.data.recipient
      };
      return {
        events: [{ payload, matchers: [route], idempotencyKey: eventKey(payload) }],
        response: { status: 200, body: '' }
      };
    }
  })
  .build();

export const emailDelivery = SlateTrigger.create(spec, {
  key: 'email_delivery',
  name: 'Email Sent or Delivered',
  description: 'Run when Customer.io sends an email or confirms delivery.'
})
  .triggerGroup(emailReporting)
  .input(eventSchema)
  .output(output.extend({ recipient: eventSchema.shape.recipient }))
  .eventAttributes(['deliveryId', 'metric', 'campaignId'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ({ input }) => {
    const { routingId: _routingId, ...output } = input;
    return { type: `email.${input.metric}`, id: eventKey(input), output };
  })
  .build();
