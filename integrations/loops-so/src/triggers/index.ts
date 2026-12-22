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

const types = {
  'contact.mailingList.subscribed': 'mailing_list_subscribed',
  'contact.mailingList.unsubscribed': 'mailing_list_unsubscribed'
} as const;
const id = z.string().min(1);
const keyBytes = (secret: string) => Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
const registration = z.object({
  signingSecret: z
    .string()
    .trim()
    .regex(/^(?:whsec_)?[A-Za-z0-9+/]+={0,2}$/)
    .refine(secret => keyBytes(secret).length > 0)
    .describe('Signing secret from Loops Settings → Webhooks.')
});
const identity = (mailingListId: string) => ({ mailingListId });
const envelope = z.object({ eventName: id, webhookSchemaVersion: z.literal('1.0.0') });
const eventSchema = envelope.extend({
  eventName: z.enum(['contact.mailingList.subscribed', 'contact.mailingList.unsubscribed']),
  deliveryId: id,
  eventTime: z.number().int().nonnegative().max(8_640_000_000_000),
  contactIdentity: z.object({ id, email: z.string(), userId: z.string().nullable() }),
  mailingList: z.object({
    id,
    name: z.string(),
    description: z.string().nullable(),
    isPublic: z.boolean()
  })
});
const outputSchema = z.object({
  contactId: id,
  email: z.string(),
  userId: z.string().nullable(),
  mailingListId: id,
  mailingList: eventSchema.shape.mailingList,
  occurredAt: z.iso.datetime()
});

export const mailingListEvents = triggerGroup(spec, {
  key: 'mailing_list_events',
  name: 'Mailing List Events',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registration,
      fullConfigSchema: registration,
      async setup(ctx) {
        return {
          webhookSetupDocument: [
            '1. In Loops **Settings → Webhooks**, open the same team that issued the connected API key. Loops allows one endpoint per account; do not overwrite an endpoint still in use.',
            `2. Enter \`${ctx.input.webhookUrl}\` as the endpoint URL. Keep the endpoint toggled off, and do not send a test. Copy the signing secret Loops provides for that endpoint.`,
            '3. Submit the signing secret here to finish registration. This URL cannot receive events or tests until registration is complete.',
            '4. Back in Loops, enable the endpoint and select **Contact subscribed to mailing list** and/or **Contact unsubscribed from mailing list**. You can now send a test from the Webhooks page.',
            'If Loops requires a successful test before revealing the secret, stop and contact Loops support; setup cannot be completed in that order. See [Loops webhooks](https://loops.so/docs/webhooks).'
          ].join('\n\n'),
          partialWebhookRegistrationPayload: {}
        };
      },
      async finish(ctx) {
        return {
          webhookRegistrationPayload: parseWithServiceError(
            registration,
            ctx.input.userWebhookRegistrationPayload,
            'Provide a valid Loops webhook signing secret.'
          )
        };
      }
    },
    async process(ctx) {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `loopsso_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST') return reject('method_invalid', 405, { Allow: 'POST' });
      const deliveryId = request.headers.get('Webhook-Id');
      const timestamp = request.headers.get('Webhook-Timestamp');
      const signature = request.headers.get('Webhook-Signature');
      if (!deliveryId || !timestamp || !signature) return reject('headers_missing', 400);
      const seconds = Number(timestamp);
      if (
        !/^\d+$/.test(timestamp) ||
        !Number.isSafeInteger(seconds) ||
        Math.abs(Math.floor(Date.now() / 1000) - seconds) > 300
      )
        return reject('timestamp_invalid', 401);
      const signatures = signature
        .split(/\s+/)
        .filter(value => /^v1,[A-Za-z0-9+/]{43}=$/.test(value));
      if (!signatures.length) return reject('signature_format', 401);
      const raw = Buffer.from(await request.arrayBuffer());
      const payload = Buffer.concat([Buffer.from(`${deliveryId}.${timestamp}.`), raw]);
      const secret = keyBytes(saved.data.signingSecret);
      // The endpoint-specific key authenticates the registration; no account
      // or endpoint ID is documented in the headers or body.
      if (
        !signatures.some(value =>
          verifyHmacSignature({
            secret,
            payload,
            signature: value,
            digest: 'base64',
            prefix: 'v1,'
          })
        )
      )
        return reject('signature_invalid', 401);
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return reject('body_invalid', 400);
      }
      const header = envelope.safeParse(body);
      if (!header.success) return reject('envelope_invalid', 400);
      if (header.data.eventName === 'testing.testEvent')
        return {
          events: [],
          response: {
            status: 200,
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ ok: true, eventName: header.data.eventName })
          }
        };
      if (!Object.hasOwn(types, header.data.eventName))
        return reject('event_unsupported', 200);
      const event = eventSchema.safeParse({ ...(body as object), deliveryId });
      if (!event.success) return reject('envelope_invalid', 400);
      return {
        events: [
          {
            payload: event.data,
            matchers: [identity(event.data.mailingList.id)],
            idempotencyKey: deliveryId
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx => {
    const lists = await new Client(ctx.auth).listMailingLists();
    return [...new Set(lists.map(list => list.id))].map(identity);
  })
  .build();

export const mailingListTriggers = eventSchema.shape.eventName.options.map(type =>
  SlateTrigger.create(spec, {
    key: types[type],
    name:
      type === 'contact.mailingList.subscribed'
        ? 'Mailing List Subscribed'
        : 'Mailing List Unsubscribed'
  })
    .triggerGroup(mailingListEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['contactId', 'mailingListId'])
    .matches(payload => eventSchema.safeParse(payload).data?.eventName === type)
    .map(async ({ input }) => ({
      type,
      id: input.deliveryId,
      output: {
        contactId: input.contactIdentity.id,
        email: input.contactIdentity.email,
        userId: input.contactIdentity.userId,
        mailingListId: input.mailingList.id,
        mailingList: input.mailingList,
        occurredAt: new Date(input.eventTime * 1000).toISOString()
      }
    }))
    .build()
);
