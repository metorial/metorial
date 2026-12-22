import {
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { webhookDigest } from '../lib/webhook-identity';
import { spec } from '../spec';

const definitions = [
  { type: 'pass.created', key: 'pass_created', name: 'Pass Created' },
  { type: 'registration.created', key: 'pass_added_to_wallet', name: 'Pass Added To Wallet' },
  {
    type: 'registration.deleted',
    key: 'pass_removed_from_wallet',
    name: 'Pass Removed From Wallet'
  },
  { type: 'scan.performed', key: 'pass_scanned', name: 'Pass Scanned' }
] as const;

const text = z.string().nullish();
const number = z.number().nullish();
const dataSchema = z.object({
  serialNumber: text,
  passSerialNumber: text,
  passTypeIdentifier: text,
  templateId: number,
  passTemplateId: number,
  url: text,
  action: text,
  authorized: z.boolean().nullish()
});
const eventSchema = z.object({
  id: z.string().min(1),
  type: z.enum(definitions.map(d => d.type)),
  created: z.string(),
  data: dataSchema
});
const envelope = z.object({
  type: z.string(),
  data: z.object({ token: z.string().optional() }).passthrough()
});
const outputSchema = z.object({
  eventId: z.string(),
  occurredAt: z.string(),
  serialNumber: z.string().nullable(),
  passTypeIdentifier: z.string().nullable(),
  templateId: z.number().nullable(),
  passUrl: z.string().nullable(),
  scanAction: z.string().nullable(),
  authorized: z.boolean().nullable()
});
const registration = z.object({
  secret: z
    .string()
    .trim()
    .min(1)
    .describe('Secret that PassSlot generated for this webhook URL.')
});
const matcher = (digest: string) => ({ passslotWebhook: digest });

const reject = (reason: string, status: number) =>
  skipWebhook(`passslot_webhook_${reason}`, { status, body: '' });

export const passEvents = triggerGroup(spec, {
  key: 'pass_events',
  name: 'Pass Events',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registration,
      fullConfigSchema: registration,
      async setup({ input }) {
        return {
          webhookSetupDocument: [
            `1. In the PassSlot dashboard, open **Webhooks** and add \`${input.webhookUrl}\`. PassSlot generates a secret for this URL.`,
            '2. Enter that secret here, and also in the optional **Webhook Secret** field of your PassSlot connection.',
            '3. Finish this setup, then verify and enable the webhook in PassSlot. Verification fails while setup is pending.'
          ].join('\n\n'),
          partialWebhookRegistrationPayload: {}
        };
      },
      async finish({ input }) {
        return {
          webhookRegistrationPayload: parseWithServiceError(
            registration,
            input.userWebhookRegistrationPayload,
            'Enter the secret of the PassSlot webhook.'
          )
        };
      }
    },
    async process(ctx) {
      const { request, webhookRegistrationPayload } = ctx.input;
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST') return reject('method_invalid', 405);
      const signature = request.headers.get('x-passslot-signature') ?? '';
      const raw = Buffer.from(await request.arrayBuffer());
      if (
        !/^sha1=[a-f0-9]{40}$/.test(signature) ||
        !verifyHmacSignature({
          secret: saved.data.secret,
          signature,
          payload: raw,
          algorithm: 'sha1',
          prefix: 'sha1=',
          digest: 'hex'
        })
      )
        return reject('signature_invalid', 401);
      let body: unknown;
      try {
        body = JSON.parse(raw.toString('utf8'));
      } catch {
        return reject('body_invalid', 400);
      }
      const message = envelope.safeParse(body);
      if (!message.success) return reject('body_invalid', 400);
      if (message.data.type === 'webhook.verify') {
        return {
          events: [],
          response: {
            status: 200,
            headers: { 'content-type': 'text/plain' },
            body: message.data.data.token ?? ''
          }
        };
      }
      const parsed = eventSchema.safeParse(body);
      if (!parsed.success) return reject('event_unsupported', 200);
      return {
        events: [
          {
            payload: parsed.data,
            matchers: [matcher(webhookDigest(saved.data.secret))],
            idempotencyKey: parsed.data.id
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ({ auth }) =>
    auth.webhookDigest ? [matcher(auth.webhookDigest)] : []
  )
  .build();

export const passTriggers = definitions.map(({ type, key, name }) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(passEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['serialNumber', 'passTypeIdentifier', 'templateId'])
    .matches(payload => eventSchema.safeParse(payload).data?.type === type)
    .map(async ({ input: { id, created, data } }) => ({
      id,
      type: key.replace('_', '.'),
      output: {
        eventId: id,
        occurredAt: created,
        serialNumber: data.serialNumber ?? data.passSerialNumber ?? null,
        passTypeIdentifier: data.passTypeIdentifier ?? null,
        templateId: data.templateId ?? data.passTemplateId ?? null,
        passUrl: data.url ?? null,
        scanAction: data.action ?? null,
        authorized: data.authorized ?? null
      }
    }))
    .build()
);
