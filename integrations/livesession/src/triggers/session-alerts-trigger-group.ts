import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const id = z.string().trim().min(1);
const registrationSchema = z.object({
  webhookId: id.describe('LiveSession webhook ID.'),
  websiteId: id.describe('Website ID assigned to the webhook.'),
  signingSecret: z
    .string()
    .min(1)
    .refine(value => Boolean(value.trim()))
    .describe(
      'Signing secret for this LiveSession webhook. Do not enter a personal access token.'
    )
});
const eventName = z.enum(['JSError', 'NetError', 'ErrorClick', 'RageClick', 'Custom']);
const visitor = z.object({ id }).passthrough();
const envelope = z.object({
  message_id: id,
  webhook_id: id,
  webhook_type: id,
  api_version: id.optional(),
  account_id: id,
  website_id: id,
  created_at: z.number().int().positive(),
  payload: z.unknown().optional()
});
const flatErrorClick = z.object({
  messsage: z.string().min(1),
  time: z.number(),
  visitor
});
const detail = z
  .object({
    event_name: z.string().optional(),
    time: z.number().optional(),
    visitor: visitor.nullish(),
    name: z.string().optional(),
    messsage: z.string().optional()
  })
  .passthrough();
const eventSchema = z.object({
  messageId: id,
  accountId: id,
  websiteId: id,
  webhookId: id,
  eventName,
  createdAt: z.number().int().positive(),
  visitorId: id.optional(),
  customEventName: z.string().optional(),
  event: detail
});
const websiteMatcher = (websiteId: string) => ({ websiteId });
const eventId = (row: z.infer<typeof eventSchema>) =>
  JSON.stringify([row.webhookId, row.messageId]);

export const sessionAlerts = triggerGroup(spec, {
  key: 'session_alerts',
  name: 'Session Alerts',
  description: 'Receives configured LiveSession error, click, and custom-event alerts.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registrationSchema,
      fullConfigSchema: registrationSchema,
      setup: async ctx => ({
        webhookSetupDocument: [
          '1. As a LiveSession Admin or Owner, open Settings → API → Webhooks. Select or create a v1.0 webhook for the website using a temporary HTTPS URL until setup is complete. Obtain its webhook ID and signing secret. If the secret is not available in your account, ask LiveSession for it.',
          '2. Enter the webhook ID, website ID, and signing secret here. Complete this setup before enabling or testing deliveries; an endpoint awaiting setup rejects requests.',
          `3. Set the destination URL to \`${ctx.input.webhookUrl}\`.`,
          '4. In LiveSession Alerts, choose this webhook destination and configure the error, click, or named custom events you want to receive.'
        ].join('\n'),
        partialWebhookRegistrationPayload: {}
      }),
      finish: async ctx => ({
        webhookRegistrationPayload: parseWithServiceError(
          registrationSchema,
          {
            ...ctx.input.partialWebhookRegistrationPayload,
            ...ctx.input.userWebhookRegistrationPayload
          },
          'Enter the LiveSession webhook ID, website ID, and signing secret.'
        )
      })
    },
    process: async ctx => {
      const skip = (
        reason: string,
        status: number,
        body: string,
        headers?: Record<string, string>
      ) => {
        ctx.warn({ reason, message: body });
        return skipWebhook(`livesession_webhook_${reason}`, { status, body, headers });
      };
      const saved = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success)
        return skip('registration_invalid', 500, 'Invalid LiveSession registration.');
      const { request } = ctx.input;
      if (request.method !== 'POST')
        return skip('method_invalid', 405, 'Expected POST.', { Allow: 'POST' });
      const signature = request.headers.get('LiveSession-Signature');
      if (!signature || !/^[A-Za-z0-9+/]{43}=$/.test(signature)) {
        return skip('signature_invalid', 401, 'Missing or malformed LiveSession signature.');
      }
      let raw: Uint8Array;
      try {
        raw = new Uint8Array(await request.arrayBuffer());
      } catch {
        return skip('body_invalid', 400, 'Could not read the LiveSession payload.');
      }
      if (
        !verifyHmacSignature({
          secret: saved.data.signingSecret,
          payload: raw,
          signature,
          digest: 'base64'
        })
      ) {
        return skip('signature_invalid', 401, 'Invalid LiveSession signature.');
      }
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('body_invalid', 400, 'Invalid LiveSession JSON or UTF-8.');
      }
      const parsed = envelope.safeParse(body);
      if (!parsed.success)
        return skip('envelope_invalid', 400, 'Invalid LiveSession delivery envelope.');
      const message = parsed.data;
      const age = Math.floor(Date.now() / 1000) - message.created_at;
      // Delivery docs allow queued events up to 24h, including retries. The
      // creation timestamp is authenticated by the raw-body signature.
      if (age > 86400 || age < -300)
        return skip(
          'timestamp_invalid',
          401,
          'LiveSession delivery is outside the replay window.'
        );
      if (
        message.webhook_id !== saved.data.webhookId ||
        message.website_id !== saved.data.websiteId
      ) {
        return skip(
          'identity_mismatch',
          403,
          'Delivery does not match the saved LiveSession webhook and website.'
        );
      }
      if (
        message.webhook_type !== 'session.event' ||
        (message.api_version !== undefined && message.api_version !== 'v1.0')
      ) {
        return skip(
          'event_unsupported',
          200,
          'Unsupported LiveSession webhook type or version.'
        );
      }
      // The official ErrorClick example sends its details alongside the signed envelope.
      // Only accept that layout when there is no nested payload.
      const candidate =
        message.payload === undefined ? flatErrorClick.safeParse(body).data : message.payload;
      const event = detail.safeParse(candidate);
      if (!event.success)
        return skip('payload_invalid', 400, 'Invalid LiveSession session event.');
      const normalized = event.data;
      const name = normalized.event_name;
      // Delivery uses Error as an alias for JSError; the ErrorClick example
      // only supplies its documented, misspelled `messsage` discriminator.
      const family = eventName.safeParse(
        name === 'Error'
          ? 'JSError'
          : (name ?? (normalized.messsage ? 'ErrorClick' : undefined))
      );
      if (!family.success) {
        return name
          ? skip('event_unsupported', 200, 'Unsupported LiveSession session event.')
          : skip('payload_invalid', 400, 'Missing LiveSession session event name.');
      }
      const payload = {
        messageId: message.message_id,
        webhookId: message.webhook_id,
        accountId: message.account_id,
        websiteId: message.website_id,
        eventName: family.data,
        createdAt: message.created_at,
        visitorId: normalized.visitor?.id,
        customEventName: family.data === 'Custom' ? normalized.name : undefined,
        event: normalized
      };
      return {
        events: [
          {
            payload,
            idempotencyKey: eventId(payload),
            matchers: [websiteMatcher(message.website_id)]
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx => {
    const websites = parseWithServiceError(
      z.array(z.object({ website_id: id })),
      await new Client(ctx.auth.token).listWebsites(),
      'LiveSession returned an invalid website list.'
    );
    return websites.map(row => websiteMatcher(row.website_id));
  })
  .build();

const sessionAlert = (
  key: string,
  name: string,
  family: z.infer<typeof eventName>,
  type: string
) =>
  SlateTrigger.create(spec, {
    key,
    name,
    description: `Fires when a configured LiveSession alert delivers ${name.toLowerCase()}.`
  })
    .triggerGroup(sessionAlerts)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['websiteId', 'visitorId', 'customEventName'])
    .matches(payload => eventSchema.safeParse(payload).data?.eventName === family)
    .map(async ({ input }) => {
      if (input.eventName !== family)
        throw createApiServiceError(
          'LiveSession alert event kind does not match this trigger.'
        );
      return { type, id: eventId(input), output: input };
    })
    .build();

export const javascriptError = sessionAlert(
  'javascript_error',
  'JavaScript Error',
  'JSError',
  'session.javascript_error'
);
export const networkError = sessionAlert(
  'network_error',
  'Network Error',
  'NetError',
  'session.network_error'
);
export const errorClick = sessionAlert(
  'error_click',
  'Error Click',
  'ErrorClick',
  'session.error_click'
);
export const rageClick = sessionAlert(
  'rage_click',
  'Rage Click',
  'RageClick',
  'session.rage_click'
);
export const customEvent = sessionAlert(
  'custom_event',
  'Custom Event',
  'Custom',
  'session.custom_event'
);
