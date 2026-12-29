import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { IterableClient } from '../lib/client';
import { spec } from '../spec';

const webhookId = z.number().int().positive();
const httpsEndpoint = z.url({ protocol: /^https$/ }).refine(value => {
  const url = new URL(value);
  return !url.username && !url.password && !url.hash;
});
const userConfig = z.object({
  dataCenter: z.enum(['us', 'eu']).describe('Data center of the Iterable project.'),
  webhookId: webhookId.describe('System webhook ID from the Iterable API list response.'),
  bearerToken: z
    .string()
    .regex(/^[A-Za-z0-9._~-]{32,256}$/)
    .describe('Unique random bearer token configured for this webhook.')
});
const registration = userConfig.extend({ endpoint: httpsEndpoint });
const envelope = z.object({
  eventName: z.string(),
  dataFields: z.object({}).loose(),
  email: z.string().nullish().catch(undefined),
  userId: z.string().nullish().catch(undefined)
});
const eventName = z.enum(['emailSend', 'emailBounce']);
const fields = z.object({
  messageId: z.string().min(1),
  createdAt: z.string().regex(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d+)? [+-]\d\d:\d\d$/),
  campaignId: z.number().int().nullish(),
  templateId: z.number().int().nullish(),
  email: z.string().nullish(),
  userId: z.string().nullish(),
  recipientState: z.string().nullish()
});
const output = fields.omit({ createdAt: true }).extend({
  eventName,
  timestamp: z.iso.datetime()
});
const eventSchema = output.extend({ routingId: z.string() });
const matcher = (dataCenter: string, id: number, endpoint: string) => ({
  routingId: createHash('sha256')
    .update(JSON.stringify([dataCenter, id, endpoint]))
    .digest('hex')
});
const failure = createApiServiceError;
const eventKey = (event: z.infer<typeof eventSchema>) =>
  JSON.stringify([
    event.routingId,
    event.eventName,
    event.messageId,
    event.timestamp,
    event.recipientState ?? null
  ]);

export const systemEmailEvents = triggerGroup(spec, {
  key: 'system_email_events',
  name: 'System Email Events',
  description: 'Receives email send and bounce events from an Iterable system webhook.',
  eventSchema
})
  .routingMatchers(async ({ auth, config }) => {
    const response = z
      .object({
        webhooks: z.array(z.object({ id: webhookId, endpoint: z.string() }))
      })
      .safeParse(
        await new IterableClient({
          token: auth.token,
          dataCenter: config.dataCenter
        }).listWebhooks()
      );
    if (!response.success) throw failure('Invalid Iterable webhook list.');
    const hooks = response.data.webhooks.filter(
      hook => httpsEndpoint.safeParse(hook.endpoint).success
    );
    if (!hooks.length) {
      throw failure(
        'No HTTPS Iterable system webhook was found. Check the project and data center, save the system webhook with the exact receiver URL, then unlink and relink the callback connection.',
        { reason: 'iterable_system_webhook_missing' }
      );
    }
    // Discovery has no selected registration; only exact routing IDs can match deliveries.
    return hooks.map(hook => matcher(config.dataCenter, hook.id, hook.endpoint));
  })
  .webhook({
    manualRegistration: {
      userConfigSchema: userConfig,
      fullConfigSchema: registration,
      setup: async ({ input }) => {
        const endpoint = httpsEndpoint.safeParse(input.webhookUrl);
        if (!endpoint.success) throw failure('An HTTPS system webhook endpoint is required.');
        return {
          partialWebhookRegistrationPayload: { endpoint: endpoint.data },
          webhookSetupDocument: [
            '1. Before linking the callback connection, open **Integrations → System Webhooks** with Manage Integrations permission and create a webhook.',
            `2. Set its endpoint exactly to ${endpoint.data}. Keep the webhook disabled. Choose OAuth 2.0 and a unique random bearer token (at least 32 characters), select Email Blast Send, Email Triggered Send and Email Bounce, then save.`,
            '3. List webhooks using the same project API key and data center you will link. Confirm that the list shows the exact URL and ID, then save the data center, ID, and token here.',
            '4. Link the callback connection to the completed setup. A connection uses one receiver per trigger group. If it was linked before the webhook was saved, or if you replace the webhook or change its URL, unlink and relink after updating setup so the new webhook is picked up.',
            '5. Enable the system webhook and generate a new email event. Confirm the trigger received it; a successful HTTP response alone does not confirm delivery. Iterable requires a 2xx response within 2 seconds.'
          ].join('\n\n')
        };
      },
      finish: async ({ input }) => {
        const saved = registration.safeParse({
          ...input.userWebhookRegistrationPayload,
          ...input.partialWebhookRegistrationPayload
        });
        if (!saved.success)
          throw failure('Provide the webhook ID, bearer token, and project data center.');
        return { webhookRegistrationPayload: saved.data };
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn({ message: 'Ignored Iterable system webhook', reason });
        return skipWebhook(`iterable_webhook_${reason}`, { status, headers, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('invalid_registration', 500);
      if (request.method !== 'POST')
        return reject('method_not_allowed', 405, { Allow: 'POST' });
      if (
        !timingSafeStringEqual(
          `Bearer ${saved.data.bearerToken}`,
          request.headers.get('authorization')
        )
      ) {
        return reject('invalid_bearer_token', 401);
      }
      let raw: unknown;
      try {
        raw = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return reject('invalid_json', 400);
      }
      const event = envelope.safeParse(raw);
      if (!event.success) return reject('invalid_envelope', 400);
      const name = eventName.safeParse(event.data.eventName);
      if (!name.success) return reject('unsupported_event', 200);
      const details = fields.safeParse(event.data.dataFields);
      if (!details.success) return reject('invalid_email_event', 400);
      const { createdAt, ...email } = details.data;
      const date = new Date(createdAt.replace(' ', 'T').replace(' ', ''));
      if (!Number.isFinite(date.getTime())) return reject('invalid_timestamp', 400);
      const route = matcher(saved.data.dataCenter, saved.data.webhookId, saved.data.endpoint);
      // Iterable documents the user identifiers as top-level payload fields.
      const address = email.email ?? event.data.email;
      const userId = email.userId ?? event.data.userId;
      const payload = {
        ...route,
        ...email,
        ...(address ? { email: address } : {}),
        ...(userId ? { userId } : {}),
        timestamp: date.toISOString(),
        eventName: name.data
      };
      return {
        events: [{ payload, matchers: [route], idempotencyKey: eventKey(payload) }],
        response: { status: 200, body: '' }
      };
    }
  })
  .build();

export const emailActivity = SlateTrigger.create(spec, {
  key: 'email_activity',
  name: 'Email Sent or Bounced',
  description: 'Run when Iterable sends an email or reports an email bounce.'
})
  .triggerGroup(systemEmailEvents)
  .input(eventSchema)
  .output(output)
  .eventAttributes(['messageId', 'campaignId', 'eventName', 'recipientState'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ({ input }) => {
    const { routingId: _routingId, ...output } = input;
    return {
      type: input.eventName === 'emailSend' ? 'email.sent' : 'email.bounced',
      id: eventKey(input),
      output
    };
  })
  .build();
