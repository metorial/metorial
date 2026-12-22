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
import { PublicClient } from '../lib/public-client';
import { spec } from '../spec';

const types = [
  'contact.created',
  'deal.created',
  'invoice.paid',
  'form_submission.received'
] as const;
type EventType = (typeof types)[number];

const target = z.object({ organizationId: z.string().min(1) });
const registration = target.extend({
  subscriptionId: z.string().min(1),
  secret: z.string().min(1)
});
const created = z.object({
  id: z.string().min(1),
  secret: z.string().min(1),
  target_url: z.string(),
  events: z.array(z.string())
});
const envelope = z.object({
  id: z.string().min(1),
  event: z.string(),
  organization_id: z.string().nullish(),
  occurred_at: z.string().nullish(),
  data: z.record(z.string(), z.unknown()).nullish()
});
const eventSchema = envelope.extend({ event: z.enum(types) });
const output = z.object({
  eventId: z.string(),
  recordId: z.string().nullable(),
  occurredAt: z.string().nullable(),
  record: z.record(z.string(), z.unknown())
});

const connect = (auth: { publicApiToken?: string; publicApiBaseUrl?: string }) => {
  if (!auth.publicApiToken) {
    throw createApiServiceError('Agiled events require a Public API Key connection.');
  }
  return new PublicClient(auth);
};
const getOrganizationId = async (client: PublicClient) =>
  parseWithServiceError(
    z.object({ organization_id: z.string().min(1) }),
    await client.getCurrentUser(),
    'Agiled returned no organization identity.'
  ).organization_id;
const targetIdentifier = (organizationId: string) => `agiled:organization:${organizationId}`;

export const recordEvents = triggerGroup(spec, {
  key: 'record_events',
  name: 'Record Events',
  description: 'New contacts, deals and form submissions, and paid invoices.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw createApiServiceError('Unexpected Agiled page token.');
        const organizationId = await getOrganizationId(connect(ctx.auth));
        return {
          targets: [
            {
              name: `Agiled workspace ${organizationId}`,
              webhookTargetIdentifier: targetIdentifier(organizationId),
              webhookTargetPayload: { organizationId },
              metadata: { organizationId },
              targetOwnership: 'single_user' as const
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const { organizationId } = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Agiled webhook target.'
        );
        const url = ctx.input.webhookUrl;
        const client = connect(ctx.auth);
        if (
          !url.startsWith('https://') ||
          ctx.input.webhookTargetIdentifier !== targetIdentifier(organizationId) ||
          (await getOrganizationId(client)) !== organizationId
        ) {
          throw createApiServiceError('Invalid Agiled workspace target or webhook URL.');
        }
        const raw = await client.createWebhookSubscription(
          { target_url: url, events: [...types], description: 'Event notifications' },
          randomUUID()
        );
        const result = created.safeParse(raw);
        if (
          !result.success ||
          result.data.target_url !== url ||
          !types.every(type => result.data.events.includes(type))
        ) {
          const createdId = z.object({ id: z.string().min(1) }).safeParse(raw);
          if (createdId.success) await client.deleteWebhookSubscription(createdId.data.id);
          throw createApiServiceError(
            'Agiled did not create the requested webhook subscription.'
          );
        }
        return {
          webhookRegistrationIdentifier: result.data.id,
          webhookRegistrationPayload: {
            organizationId,
            subscriptionId: result.data.id,
            secret: result.data.secret
          }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Agiled webhook registration.'
        );
        const client = connect(ctx.auth);
        if ((await getOrganizationId(client)) !== saved.organizationId) {
          throw createApiServiceError('The Agiled workspace changed.');
        }
        try {
          await client.deleteWebhookSubscription(saved.subscriptionId);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
          const remaining = await client.listWebhookSubscriptions();
          if (remaining.some(item => item.id === saved.subscriptionId)) throw error;
        }
      }
    },
    // https://docs.agiled.app/docs/developers/webhook-signatures
    process: async ctx => {
      const reject = (reason: string, status: number) =>
        skipWebhook(`agiled_webhook_${reason}`, { status });
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      const request = ctx.input.request;
      if (request.method !== 'POST') return reject('method_invalid', 405);
      const timestamp = request.headers.get('x-agiled-webhook-timestamp');
      const signature = request.headers.get('x-agiled-webhook-signature');
      const raw = Buffer.from(await request.arrayBuffer());
      if (
        !timestamp ||
        !signature ||
        !verifyHmacSignature({
          secret: saved.data.secret,
          signature: signature.replace(/^sha256=/, ''),
          payload: Buffer.concat([Buffer.from(`${timestamp}.`), raw]),
          digest: 'hex'
        })
      ) {
        return reject('signature_invalid', 401);
      }
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return reject('body_invalid', 400);
      }
      const parsed = envelope.safeParse(body);
      if (!parsed.success) return reject('body_invalid', 400);
      if (
        parsed.data.organization_id &&
        parsed.data.organization_id !== saved.data.organizationId
      ) {
        return reject('organization_mismatch', 403);
      }
      const event = eventSchema.safeParse(parsed.data);
      if (!event.success) return reject('event_unsupported', 200);
      return {
        // Automatic registrations are routed by target, not by matchers.
        events: [{ payload: event.data, matchers: [], idempotencyKey: event.data.id }],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => [])
  .build();

const recordTrigger = (type: EventType, key: string, name: string, description: string) =>
  SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(recordEvents)
    .input(eventSchema)
    .output(output)
    .eventAttributes(['recordId'])
    .matches(value => eventSchema.safeParse(value).data?.event === type)
    .map(async ({ input }) => {
      const data = input.data ?? {};
      return {
        type,
        id: input.id,
        output: {
          eventId: input.id,
          recordId:
            typeof data.id === 'string' || typeof data.id === 'number'
              ? String(data.id)
              : null,
          occurredAt: input.occurred_at ?? null,
          record: data
        }
      };
    })
    .build();

export const contactCreated = recordTrigger(
  'contact.created',
  'contact_created',
  'Contact Created',
  'A new contact was added.'
);
export const dealCreated = recordTrigger(
  'deal.created',
  'deal_created',
  'Deal Created',
  'A new deal was added.'
);
export const invoicePaid = recordTrigger(
  'invoice.paid',
  'invoice_paid',
  'Invoice Paid',
  'An invoice was paid.'
);
export const formSubmissionReceived = recordTrigger(
  'form_submission.received',
  'form_submission_received',
  'Form Submission Received',
  'A form received a new submission.'
);
