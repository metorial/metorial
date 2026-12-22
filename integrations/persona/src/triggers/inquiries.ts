import { randomUUID } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { PersonaClient } from '../lib/client';
import { spec } from '../spec';
import {
  archive,
  assertEnvironment,
  confirmedRemoved,
  environment,
  getSigningSecret
} from './webhooks';

const types = ['inquiry.completed', 'inquiry.approved', 'inquiry.declined'] as const;
const target = z.object({ environmentId: z.string().min(1) });
const registration = target.extend({
  webhookId: z.string().min(1),
  secret: z.string().min(1)
});
const createdHook = z.object({ data: z.object({ id: z.string().regex(/^wbh_/) }) });
const linkage = z.object({ data: z.object({ id: z.string() }).nullish() }).nullish();
const delivery = z.object({
  data: z.object({
    id: z.string().min(1),
    attributes: z.object({
      name: z.string(),
      'created-at': z.string().nullish(),
      payload: z.unknown()
    })
  })
});
const inquiry = z.object({
  data: z.object({
    id: z.string().min(1),
    attributes: z.object({
      status: z.string().nullish(),
      'reference-id': z.string().nullish()
    }),
    relationships: z
      .object({ account: linkage, 'inquiry-template': linkage, template: linkage })
      .nullish()
  })
});
const eventSchema = z.object({
  eventId: z.string(),
  event: z.enum(types),
  inquiryId: z.string(),
  status: z.string().nullable(),
  referenceId: z.string().nullable(),
  accountId: z.string().nullable(),
  templateId: z.string().nullable(),
  createdAt: z.string().nullable()
});

export const inquiryOutcomes = triggerGroup(spec, {
  key: 'inquiry_outcomes',
  name: 'Inquiry Outcomes',
  description: 'Completed, approved, and declined inquiries in the Persona environment.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      async webhookTargetList(ctx) {
        if (ctx.input.pageToken !== null) {
          throw createApiServiceError('Invalid Persona target page token.');
        }
        let response: Awaited<ReturnType<PersonaClient['listWebhookStatus']>>;
        try {
          response = await new PersonaClient(ctx.auth).listWebhookStatus(1);
        } catch (error) {
          const status = getUpstreamErrorStatus(error);
          if (status === 403 || status === 404) return { targets: [], nextPageToken: null };
          throw error;
        }
        const owner = environment(response);
        return {
          targets: [
            {
              name: 'Persona environment',
              webhookTargetIdentifier: owner.environmentId,
              webhookTargetPayload: owner,
              metadata: {},
              targetOwnership: 'multi_user'
            }
          ],
          nextPageToken: null
        };
      },
      async webhookRegister(ctx) {
        const owner = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Persona webhook target.'
        );
        const client = new PersonaClient(ctx.auth);
        const operation = ctx.input.operationId ?? randomUUID();
        const result = await client.createInquiryWebhook(
          ctx.input.webhookUrl,
          `Inquiry outcomes ${operation.slice(0, 8)}`,
          types,
          operation
        );
        assertEnvironment(result, owner.environmentId);
        const { id } = parseWithServiceError(
          createdHook,
          result.body,
          'Persona did not identify the created webhook.'
        ).data;
        let secret: string;
        try {
          secret = getSigningSecret(result.body);
          await client.changeWebhookStatus(id, 'enable');
        } catch (error) {
          await archive(client, id, owner.environmentId);
          throw error;
        }
        return {
          webhookRegistrationIdentifier: id,
          webhookRegistrationPayload: { ...owner, webhookId: id, secret }
        };
      },
      async webhookUnregister(ctx) {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid Persona webhook registration.'
        );
        const client = new PersonaClient(ctx.auth);
        assertEnvironment(await client.listWebhookStatus(1), saved.environmentId);
        try {
          await archive(client, saved.webhookId, saved.environmentId);
        } catch (error) {
          const status = getUpstreamErrorStatus(error);
          if (status !== 404 && status !== 409 && status !== 422) throw error;
          if (!(await confirmedRemoved(client, saved.webhookId, saved.environmentId))) {
            throw error;
          }
        }
      }
    },
    async process(ctx) {
      const reject = (reason: string, status: number) =>
        skipWebhook(`persona_inquiry_webhook_${reason}`, { status });
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST') return reject('method_invalid', 405);
      const sets = [
        ...(request.headers.get('persona-signature') ?? '').matchAll(
          /t=(\d{1,12}),v1=([a-f0-9]{64})/g
        )
      ];
      const raw = await request.text();
      const now = Date.now() / 1000;
      const valid = sets.some(
        ([, timestamp, signature]) =>
          Math.abs(now - Number(timestamp)) <= 300 &&
          verifyHmacSignature({
            secret: saved.data.secret,
            payload: `${timestamp}.${raw}`,
            signature: signature ?? '',
            digest: 'hex'
          })
      );
      if (!valid) return reject('signature_invalid', 401);
      let body: unknown;
      try {
        body = JSON.parse(raw);
      } catch {
        return reject('body_invalid', 400);
      }
      const parsed = delivery.safeParse(body);
      if (!parsed.success) return reject('body_unrecognized', 200);
      const { id, attributes } = parsed.data.data;
      const event = z.enum(types).safeParse(attributes.name);
      if (!event.success) return reject('event_unsupported', 200);
      const found = inquiry.safeParse(attributes.payload);
      if (!found.success) return reject('inquiry_unrecognized', 200);
      const data = found.data.data;
      const relationships = data.relationships;
      return {
        events: [
          {
            payload: {
              eventId: id,
              event: event.data,
              inquiryId: data.id,
              status: data.attributes.status ?? null,
              referenceId: data.attributes['reference-id'] ?? null,
              accountId: relationships?.account?.data?.id ?? null,
              templateId:
                relationships?.['inquiry-template']?.data?.id ??
                relationships?.template?.data?.id ??
                null,
              createdAt: attributes['created-at'] ?? null
            },
            matchers: [],
            idempotencyKey: id
          }
        ],
        response: { status: 200 }
      };
    }
  })
  // Automatic webhook routing uses the verified registration's subscriptions.
  .routingMatchers(async () => [])
  .build();

export const inquiryTriggers = (
  [
    ['inquiry.completed', 'inquiry_completed', 'Inquiry Completed'],
    ['inquiry.approved', 'inquiry_approved', 'Inquiry Approved'],
    ['inquiry.declined', 'inquiry_declined', 'Inquiry Declined']
  ] as const
).map(([event, key, name]) =>
  SlateTrigger.create(spec, {
    key,
    name,
    description: `An identity verification inquiry was ${event.split('.')[1]}.`
  })
    .triggerGroup(inquiryOutcomes)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['inquiryId', 'status', 'templateId'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.event === event;
    })
    .map(async ({ input }) => ({ type: event, id: input.eventId, output: input }))
    .build()
);
