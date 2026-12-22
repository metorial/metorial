import { randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const registration = z.object({
  apiAccessKey: z
    .string()
    .trim()
    .min(1)
    .describe('API Access Key from the Developer page, used to verify deliveries.')
});
const savedSchema = registration.extend({ token: z.string().min(32) });
const types = ['document_completed', 'document_declined'] as const;
const optional = z.union([z.string(), z.number()]).nullish();
const delivery = z.object({
  event_time: z.union([z.number().int(), z.string().regex(/^\d+$/)]),
  event_type: z.string(),
  event_hash: z.string().regex(/^[a-f0-9]{64}$/),
  meta: z.object({ related_document_hash: optional, related_business_id: optional }).nullish(),
  signer: z.object({ name: z.string().nullish(), email: z.string().nullish() }).nullish()
});
const eventSchema = z.object({
  eventType: z.enum(types),
  documentHash: z.string(),
  businessId: z.string(),
  occurredAt: z.string().nullable(),
  signerName: z.string().nullable(),
  signerEmail: z.string().nullable()
});

export const accountDocuments = triggerGroup(spec, {
  key: 'account_documents',
  name: 'Account Document Events',
  description: 'Completed and declined documents across all businesses of the account.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registration,
      fullConfigSchema: savedSchema,
      setup: async ({ input }) => {
        // The provider signs only the event time and type, so the URL carries a secret too.
        const token = randomBytes(32).toString('hex');
        const url = new URL(input.webhookUrl);
        url.searchParams.set('token', token);
        return {
          webhookSetupDocument: [
            '1. In Xodo Sign, open the **Developer** page and copy your **API Access Key**.',
            '2. Enter that key here and complete this setup first.',
            `3. On the Developer page, enter \`${url.href}\` as the **Webhook URL** and save. Paste the full URL unchanged, including everything after the question mark, and keep it private.`,
            '4. To stop deliveries, remove the Webhook URL.'
          ].join('\n\n'),
          partialWebhookRegistrationPayload: { token }
        };
      },
      finish: async ({ input }) => ({
        webhookRegistrationPayload: parseWithServiceError(
          savedSchema,
          {
            ...input.partialWebhookRegistrationPayload,
            ...input.userWebhookRegistrationPayload
          },
          'Enter the Xodo Sign API Access Key.'
        )
      })
    },
    process: async ctx => {
      const reject = (reason: string, status: number) =>
        skipWebhook(`eversign_webhook_${reason}`, { status });
      const saved = savedSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST') return reject('method_invalid', 405);
      const token = new URL(request.url).searchParams.get('token');
      if (!timingSafeStringEqual(saved.data.token, token)) {
        return reject('token_invalid', 401);
      }
      let body: unknown;
      try {
        body = JSON.parse(await request.text());
      } catch {
        return reject('body_invalid', 400);
      }
      const parsed = delivery.safeParse(body);
      if (!parsed.success) return reject('signature_invalid', 401);
      const data = parsed.data;
      if (
        !verifyHmacSignature({
          secret: saved.data.apiAccessKey,
          payload: `${data.event_time}${data.event_type}`,
          signature: data.event_hash,
          digest: 'hex'
        })
      ) {
        return reject('signature_invalid', 401);
      }
      const eventType = z.enum(types).safeParse(data.event_type);
      if (!eventType.success) return reject('event_unsupported', 200);
      const documentHash = String(data.meta?.related_document_hash ?? '');
      const businessId = String(data.meta?.related_business_id ?? '');
      if (!documentHash || !businessId) return reject('document_missing', 200);
      const at = new Date(Number(data.event_time) * 1000);
      return {
        events: [
          {
            payload: {
              eventType: eventType.data,
              documentHash,
              businessId,
              occurredAt: Number.isNaN(at.getTime()) ? null : at.toISOString(),
              signerName: data.signer?.name ?? null,
              signerEmail: data.signer?.email ?? null
            },
            matchers: [{ businessId }],
            // event_hash covers only time and type, so it repeats across documents.
            idempotencyKey: `${eventType.data}:${documentHash}:${data.event_time}`
          }
        ],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async ctx => {
    const client = new Client({
      token: ctx.auth.token,
      isOauth: ctx.auth.authType === 'oauth'
    });
    const businesses = z
      .array(z.object({ business_id: z.union([z.string(), z.number()]) }))
      .safeParse(await client.listBusinesses());
    if (!businesses.success) {
      throw createApiServiceError('Xodo Sign returned an invalid business list.');
    }
    return businesses.data.map(item => ({ businessId: String(item.business_id) }));
  })
  .build();

export const accountDocumentTriggers = (
  [
    ['document_completed', 'any_document_completed', 'Any Document Completed'],
    ['document_declined', 'any_document_declined', 'Any Document Declined']
  ] as const
).map(([eventType, key, name]) =>
  SlateTrigger.create(spec, {
    key,
    name,
    description: `Any document in the account was ${eventType.split('_')[1]}.`
  })
    .triggerGroup(accountDocuments)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['businessId', 'documentHash'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.eventType === eventType;
    })
    .map(async ({ input }) => ({
      type: eventType.replace('_', '.'),
      id: `${input.documentHash}:${eventType}`,
      output: input
    }))
    .build()
);
