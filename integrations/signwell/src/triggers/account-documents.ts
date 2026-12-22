import { randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { SignWellClient } from '../lib/client';
import { spec } from '../spec';

const types = ['document_completed', 'document_declined'] as const;
const target = z.object({ accountId: z.string().min(1), workspaceId: z.string().min(1) });
const registration = target.extend({
  webhookId: z.string().min(1),
  token: z.string().min(32)
});
const hook = z.object({ id: z.string().min(1), callback_url: z.string().nullish() });
const delivery = z.object({
  event: z.object({ type: z.string(), time: z.number().int(), hash: z.string() }),
  data: z.object({ object: z.record(z.string(), z.unknown()).nullish() }).nullish()
});
const text = z.string().nullish();
const document = z.object({
  id: z.string().min(1),
  name: text,
  status: text,
  test_mode: z.boolean().nullish(),
  updated_at: text,
  recipients: z.array(z.object({ name: text, email: text })).nullish()
});
const eventSchema = z.object({
  eventType: z.enum(types),
  documentId: z.string(),
  name: z.string().nullable(),
  status: z.string().nullable(),
  testMode: z.boolean().nullable(),
  recipients: z.array(z.object({ name: z.string().nullable(), email: z.string().nullable() })),
  occurredAt: z.string().nullable()
});

const identify = async (client: SignWellClient) => {
  const { account, workspace } = await client.getMe();
  return { accountId: account.id, workspaceId: workspace?.id ?? account.id };
};
const targetId = (value: z.infer<typeof target>) =>
  `signwell:${value.accountId}:${value.workspaceId}`;

export const accountDocuments = triggerGroup(spec, {
  key: 'account_documents',
  name: 'Account Document Events',
  description: 'Completed and declined documents across the SignWell account.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null) {
          throw createApiServiceError('Invalid SignWell target page token.');
        }
        const current = await identify(new SignWellClient(ctx.auth));
        return {
          targets: [
            {
              name: 'SignWell workspace',
              webhookTargetIdentifier: targetId(current),
              webhookTargetPayload: current,
              metadata: {},
              targetOwnership: 'multi_user' as const
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const client = new SignWellClient(ctx.auth);
        const current = await identify(client);
        if (ctx.input.webhookTargetIdentifier !== targetId(current)) {
          throw createApiServiceError('The SignWell workspace changed.');
        }
        // The provider signs only the event type and time, so the URL carries a secret too.
        const token = randomBytes(32).toString('hex');
        const url = new URL(ctx.input.webhookUrl);
        url.searchParams.set('token', token);
        const created = parseWithServiceError(
          hook,
          await client.createWebhook(url.href),
          'SignWell did not return the created webhook.'
        );
        if (created.callback_url !== url.href) {
          await client.deleteWebhook(created.id);
          throw createApiServiceError('SignWell did not save the requested webhook URL.');
        }
        return {
          webhookRegistrationIdentifier: created.id,
          webhookRegistrationPayload: { ...current, webhookId: created.id, token }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved SignWell webhook registration.'
        );
        const client = new SignWellClient(ctx.auth);
        if (targetId(await identify(client)) !== targetId(saved)) {
          throw createApiServiceError('The SignWell workspace changed.');
        }
        try {
          await client.deleteWebhook(saved.webhookId);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
          const listed = parseWithServiceError(
            z.array(hook),
            await client.listWebhooks(),
            'SignWell returned an invalid webhook list.'
          );
          if (listed.some(item => item.id === saved.webhookId)) throw error;
        }
      }
    },
    process: async ctx => {
      const reject = (reason: string, status: number) =>
        skipWebhook(`signwell_webhook_${reason}`, { status });
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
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
      const { type, time, hash } = parsed.data.event;
      // SignWell uses the webhook ID as the signing key.
      if (
        !verifyHmacSignature({
          secret: saved.data.webhookId,
          payload: `${type}@${time}`,
          signature: hash,
          digest: 'hex'
        })
      ) {
        return reject('signature_invalid', 401);
      }
      const eventType = z.enum(types).safeParse(type);
      if (!eventType.success) return reject('event_unsupported', 200);
      const found = document.safeParse(parsed.data.data?.object);
      if (!found.success) return reject('document_unrecognized', 200);
      const doc = found.data;
      const at = new Date(time * 1000);
      return {
        events: [
          {
            payload: {
              eventType: eventType.data,
              documentId: doc.id,
              name: doc.name ?? null,
              status: doc.status ?? null,
              testMode: doc.test_mode ?? null,
              recipients: (doc.recipients ?? []).map(r => ({
                name: r.name ?? null,
                email: r.email ?? null
              })),
              occurredAt: Number.isNaN(at.getTime()) ? null : at.toISOString()
            },
            matchers: [],
            idempotencyKey: `${eventType.data}:${doc.id}`
          }
        ],
        response: { status: 200 }
      };
    }
  })
  // Automatic webhooks route by target subscription.
  .routingMatchers(async () => [])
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
    .eventAttributes(['documentId'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.eventType === eventType;
    })
    .map(async ({ input }) => ({
      type: eventType.replace('_', '.'),
      id: `${input.documentId}:${eventType}`,
      output: input
    }))
    .build()
);
