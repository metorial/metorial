import {
  anyOf,
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { HUBSPOT_DEVELOPER_PLATFORM_OAUTH_METHOD_ID } from '../auth';
import { spec } from '../spec';

const objectTypes = {
  '0-1': { key: 'contact', name: 'Contact', scope: 'crm.objects.contacts.read' },
  '0-2': { key: 'company', name: 'Company', scope: 'crm.objects.companies.read' },
  '0-3': { key: 'deal', name: 'Deal', scope: 'crm.objects.deals.read' }
} as const;
const objectTypeId = z.enum(['0-1', '0-2', '0-3']);
const subscriptionType = z.enum([
  'object.creation',
  'object.deletion',
  'object.propertyChange'
]);
const decimalId = z.string().regex(/^[1-9]\d{0,31}$/);
const providerId = z.union([z.number().int().positive(), decimalId]).transform(String);
const recipient = z.object({ appId: decimalId, portalId: decimalId });
const userConfigSchema = z.object({
  appId: decimalId.describe('The numeric ID of the HubSpot developer platform app.'),
  clientSecret: z
    .string()
    .min(1)
    .max(512)
    .describe('The client secret from the app’s Auth tab.')
});
const registrationSchema = userConfigSchema.extend({
  webhookUrl: z.url({ protocol: /^https$/ }).refine(url => {
    const parsed = new URL(url);
    return !parsed.username && !parsed.password && !parsed.hash;
  })
});
const envelopeItem = z.looseObject({
  appId: providerId,
  portalId: providerId,
  subscriptionType: z.string()
});
const eventDetails = z.object({
  objectId: providerId,
  subscriptionId: providerId,
  eventId: z.union([z.number().int(), z.string().regex(/^-?\d{1,32}$/)]).transform(String),
  occurredAt: z.number().int().nonnegative().max(253_402_300_799_999),
  changeSource: z.string().optional(),
  sourceId: z.string().optional(),
  propertyName: z.string().min(1).optional(),
  propertyValue: z.string().nullish()
});
const eventSchema = recipient.extend({
  objectTypeId,
  subscriptionType,
  objectType: z.enum(['contact', 'company', 'deal']),
  objectId: decimalId,
  subscriptionId: decimalId,
  eventId: z.string(),
  occurredAt: z.iso.datetime(),
  changeSource: z.string().optional(),
  sourceId: z.string().optional(),
  propertyName: z.string().optional(),
  propertyValue: z.string().nullable().optional()
});
type Event = z.infer<typeof eventSchema>;
const identity = (appId: string, portalId: string) => ({ appId, portalId });
const stableId = (e: Event) =>
  seenEntryKey(
    JSON.stringify([
      e.appId,
      e.portalId,
      e.subscriptionId,
      e.eventId,
      e.subscriptionType,
      e.objectTypeId,
      e.objectId,
      e.occurredAt,
      e.propertyName ?? null,
      e.propertyValue ?? null
    ])
  );
const maxTimestampSkew = 5 * 60 * 1000;

// Only decode the escapes listed in HubSpot's v3 validation protocol.
const signedUri = (url: string) =>
  url.replace(/%(?:3a|2f|3f|40|21|24|27|28|29|2a|2c|3b)/gi, escaped =>
    decodeURIComponent(escaped)
  );

export const crmEvents = triggerGroup(spec, {
  key: 'crm_events',
  name: 'HubSpot CRM Events',
  description:
    'Receive contact, company, and deal changes from a connected HubSpot developer platform app.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema,
      fullConfigSchema: registrationSchema,
      setup: async ctx => ({
        webhookSetupDocument: [
          'Use the HubSpot developer platform app that you installed in the account you want to monitor.',
          'Enter the app’s numeric ID and its client secret from the app’s Auth tab and complete this setup before you upload or activate the webhook.',
          `In the app project’s webhook configuration (\`webhooks/*-hsmeta.json\`), set \`config.settings.targetUrl\` to \`${ctx.input.webhookUrl}\`.`,
          'In `config.subscriptions.crmObjects`, add active `object.creation`, `object.deletion`, and/or `object.propertyChange` subscriptions for `contact`, `company`, or `deal`. Set `propertyName` for each property subscription.',
          'Upload and deploy the app project. Incoming deliveries must include a HubSpot v3 signature. The app must have CRM read access for the subscribed object types.',
          '[HubSpot webhook setup instructions](https://developers.hubspot.com/docs/apps/developer-platform/add-features/configure-webhooks)'
        ].join('\n\n'),
        partialWebhookRegistrationPayload: { webhookUrl: ctx.input.webhookUrl }
      }),
      finish: async ctx => {
        const webhookUrl = ctx.input.partialWebhookRegistrationPayload?.webhookUrl;
        if (webhookUrl !== ctx.input.webhookUrl) {
          throw createApiServiceError(
            'The HubSpot webhook URL changed. Restart the webhook setup.'
          );
        }
        return {
          webhookRegistrationPayload: parseWithServiceError(
            registrationSchema,
            { ...ctx.input.userWebhookRegistrationPayload, webhookUrl },
            'Provide the numeric HubSpot app ID and client secret for this HTTPS webhook.'
          )
        };
      }
    },
    process: async ctx => {
      const { request } = ctx.input;
      const skip = (
        reason: string,
        status: number,
        body: string,
        headers?: Record<string, string>
      ) => {
        ctx.warn({ message: reason });
        return skipWebhook(reason, { status, body, headers });
      };
      const registration = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!registration.success) {
        return skip(
          'hubspot_webhook_registration_invalid',
          500,
          'Invalid webhook registration'
        );
      }
      if (request.method !== 'POST') {
        return skip('hubspot_webhook_method_invalid', 405, 'Method not allowed', {
          Allow: 'POST'
        });
      }
      const signature = request.headers.get('x-hubspot-signature-v3');
      const timestamp = request.headers.get('x-hubspot-request-timestamp');
      if (
        !signature ||
        !/^[A-Za-z0-9+/]{43}=$/.test(signature) ||
        !timestamp ||
        !/^\d{13}$/.test(timestamp)
      ) {
        return skip(
          'hubspot_webhook_signature_missing_or_invalid',
          401,
          'Invalid v3 signature or timestamp'
        );
      }
      if (Math.abs(Date.now() - Number(timestamp)) > maxTimestampSkew) {
        return skip(
          'hubspot_webhook_timestamp_outside_window',
          401,
          'Timestamp outside replay window'
        );
      }
      let raw: Uint8Array;
      try {
        raw = new Uint8Array(await request.arrayBuffer());
      } catch {
        return skip('hubspot_webhook_body_unreadable', 400, 'Unreadable body');
      }
      if (
        !verifyHmacSignature({
          secret: registration.data.clientSecret,
          signature,
          payload: Buffer.concat([
            Buffer.from(`POST${signedUri(registration.data.webhookUrl)}`),
            raw,
            Buffer.from(timestamp)
          ]),
          digest: 'base64'
        })
      ) {
        return skip('hubspot_webhook_signature_invalid', 401, 'Invalid v3 signature');
      }
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('hubspot_webhook_json_invalid', 400, 'Invalid UTF-8 or JSON');
      }
      const batch = z.array(envelopeItem).max(100).safeParse(body);
      if (!batch.success) {
        return skip('hubspot_webhook_envelope_invalid', 400, 'Invalid event batch');
      }
      if (batch.data.some(item => item.appId !== registration.data.appId)) {
        return skip('hubspot_webhook_app_mismatch', 403, 'Wrong HubSpot app');
      }
      const events = new Map<
        string,
        { payload: Event; matchers: z.infer<typeof recipient>[]; idempotencyKey: string }
      >();
      for (const item of batch.data) {
        const type = subscriptionType.safeParse(item.subscriptionType);
        const object = objectTypeId.safeParse(item.objectTypeId);
        if (!type.success) continue;
        if (typeof item.objectTypeId !== 'string') {
          return skip('hubspot_webhook_event_invalid', 400, 'Invalid CRM event');
        }
        if (!object.success) continue;
        const details = eventDetails.safeParse(item);
        if (
          !details.success ||
          (type.data === 'object.propertyChange' && !details.data.propertyName)
        ) {
          return skip('hubspot_webhook_event_invalid', 400, 'Invalid CRM event');
        }
        const match = identity(item.appId, item.portalId);
        const payload: Event = {
          ...match,
          ...details.data,
          occurredAt: new Date(details.data.occurredAt).toISOString(),
          objectTypeId: object.data,
          objectType: objectTypes[object.data].key,
          subscriptionType: type.data
        };
        const idempotencyKey = stableId(payload);
        events.set(idempotencyKey, { payload, matchers: [match], idempotencyKey });
      }
      if (events.size === 0) {
        return skip('hubspot_webhook_events_unsupported', 200, '');
      }
      return { events: [...events.values()], response: { status: 200, body: '' } };
    }
  })
  .routingMatchers(async ctx => {
    const match = recipient.safeParse({ appId: ctx.auth.appId, portalId: ctx.auth.hubId });
    return match.success ? [identity(match.data.appId, match.data.portalId)] : [];
  })
  .build();

export const crmTriggers = objectTypeId.options.map(id => {
  const { key, name, scope } = objectTypes[id];
  const schema = eventSchema.extend({
    objectTypeId: z.literal(id),
    objectType: z.literal(key)
  });
  return SlateTrigger.create(spec, {
    key: `${key}_changed`,
    name: `${name} Changed`,
    description: `Reports creation, deletion, and subscribed property changes for a HubSpot ${key}.`
  })
    .triggerGroup(crmEvents)
    .authMethods([HUBSPOT_DEVELOPER_PLATFORM_OAUTH_METHOD_ID])
    .scopes(anyOf(scope))
    .input(schema)
    .output(schema)
    .eventAttributes(['portalId', 'objectId', 'subscriptionType', 'propertyName'])
    .matches(payload => schema.safeParse(payload).success)
    .map(async ({ input }) => ({
      type: input.subscriptionType.replace('object.', `${key}.`),
      id: stableId(input),
      output: input
    }))
    .build();
});
