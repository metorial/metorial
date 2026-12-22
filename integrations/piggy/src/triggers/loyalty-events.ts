import { randomBytes } from 'node:crypto';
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

const types = ['contact_created', 'credit_reception_created'] as const;
const identifier = (type: (typeof types)[number]) => `piggy:${type}`;
const target = z.object({ eventType: z.enum(types) });
const registration = target.extend({
  subscriptionUuid: z.string().min(1),
  url: z.string().min(1),
  secret: z.string().min(1)
});
const subscription = z.object({ uuid: z.string().min(1), url: z.string() });
const envelope = z.object({
  events: z
    .array(
      z.object({
        event_uuid: z.string().min(1),
        event_type: z.string(),
        data: z.record(z.string(), z.unknown())
      })
    )
    .min(1)
});
const eventSchema = z.object({
  eventUuid: z.string(),
  eventType: z.enum(types),
  data: z.record(z.string(), z.unknown())
});

const text = z.string().nullish();
const amount = z.union([z.number(), z.string()]).nullish();
const contactData = z.object({
  contact: z.object({
    uuid: z.string(),
    email: text,
    current_values: z.object({ firstname: text, lastname: text }).nullish(),
    created_at: text
  })
});
const receptionData = z.object({
  credit_reception: z.object({
    uuid: z.string(),
    credits: amount,
    unit_value: amount,
    unit: z.object({ name: text }).nullish(),
    contact: z
      .object({
        uuid: text,
        email: text,
        loyalty_balance: z.object({ balance: amount }).nullish()
      })
      .nullish(),
    business_profile: z.object({ uuid: text, name: text }).nullish(),
    created_at: text
  })
});

const reject = (reason: string, status: number) =>
  skipWebhook(`piggy_webhook_${reason}`, {
    status,
    ...(status === 405 ? { headers: { Allow: 'POST' } } : {})
  });

export const loyaltyEvents = triggerGroup(spec, {
  key: 'loyalty_events',
  name: 'Loyalty Events',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw createApiServiceError('Unexpected Piggy page token.');
        return {
          targets: types.map(eventType => ({
            name: eventType === 'contact_created' ? 'New contacts' : 'New credit receptions',
            webhookTargetIdentifier: identifier(eventType),
            webhookTargetPayload: { eventType },
            metadata: { eventType },
            targetOwnership: 'single_user' as const
          })),
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const { eventType } = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Piggy webhook target.'
        );
        if (
          ctx.input.webhookTargetIdentifier !== identifier(eventType) ||
          !ctx.input.webhookUrl.startsWith('https://')
        )
          throw createApiServiceError('Invalid Piggy webhook target or URL.');
        const client = new Client(ctx.auth);
        // Piggy replaces an integration's existing subscription for an event type on create.
        const existing = await client.listWebhookSubscriptions({ eventType });
        if (existing.data.some((hook: any) => hook.url !== ctx.input.webhookUrl))
          throw createApiServiceError(
            `This Piggy account already has a ${eventType} webhook subscription. Creating another could replace it, so remove the existing one first.`
          );
        const secret = randomBytes(32).toString('hex');
        const created = parseWithServiceError(
          subscription,
          (
            await client.createWebhookSubscription({
              name: `Event notifications (${eventType})`,
              eventType,
              url: ctx.input.webhookUrl,
              secret,
              version: 'V2'
            })
          ).data,
          'Piggy did not return the created webhook subscription.'
        );
        return {
          webhookRegistrationIdentifier: created.uuid,
          webhookRegistrationPayload: {
            eventType,
            subscriptionUuid: created.uuid,
            url: ctx.input.webhookUrl,
            secret
          }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Piggy webhook registration.'
        );
        const client = new Client(ctx.auth);
        const existing = await client.listWebhookSubscriptions({ eventType: saved.eventType });
        const ours = existing.data.some(
          (hook: any) => hook.uuid === saved.subscriptionUuid && hook.url === saved.url
        );
        if (ours) await client.deleteWebhookSubscription(saved.subscriptionUuid);
      }
    },
    process: async ctx => {
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST') return reject('method_invalid', 405);
      const signature = request.headers.get('signature') ?? '';
      const raw = new Uint8Array(await request.arrayBuffer());
      if (
        !/^[a-f0-9]{64}$/.test(signature) ||
        !verifyHmacSignature({
          secret: saved.data.secret,
          signature,
          payload: raw,
          digest: 'hex'
        })
      )
        return reject('signature_invalid', 401);
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return reject('body_invalid', 400);
      }
      const parsed = envelope.safeParse(body);
      if (!parsed.success) return reject('body_invalid', 400);
      return {
        events: parsed.data.events
          .filter(event => event.event_type === saved.data.eventType)
          .map(event => ({
            payload: {
              eventUuid: event.event_uuid,
              eventType: saved.data.eventType,
              data: event.data
            },
            idempotencyKey: event.event_uuid,
            matchers: []
          })),
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async () => []) // Automatic webhooks route by target subscription.
  .build();

export const contactCreated = SlateTrigger.create(spec, {
  key: 'contact_created',
  name: 'Contact Created',
  description: 'A new loyalty contact was created.'
})
  .triggerGroup(loyaltyEvents)
  .input(eventSchema)
  .output(
    z.object({
      contactUuid: z.string(),
      email: z.string().optional(),
      firstName: z.string().optional(),
      lastName: z.string().optional(),
      createdAt: z.string().optional()
    })
  )
  .matches(event => (event as { eventType?: string } | null)?.eventType === 'contact_created')
  .map(async ({ input }) => {
    const { contact } = parseWithServiceError(
      contactData,
      input.data,
      'Piggy sent an unexpected contact event.'
    );
    return {
      type: input.eventType,
      id: input.eventUuid,
      output: {
        contactUuid: contact.uuid,
        email: contact.email ?? undefined,
        firstName: contact.current_values?.firstname ?? undefined,
        lastName: contact.current_values?.lastname ?? undefined,
        createdAt: contact.created_at ?? undefined
      }
    };
  })
  .build();

const toNumber = (value: number | string | null | undefined) =>
  value === null || value === undefined || !Number.isFinite(Number(value))
    ? undefined
    : Number(value);

export const creditReceptionCreated = SlateTrigger.create(spec, {
  key: 'credit_reception_created',
  name: 'Credits Received',
  description: 'A contact received loyalty credits, for example after a purchase.'
})
  .triggerGroup(loyaltyEvents)
  .input(eventSchema)
  .output(
    z.object({
      creditReceptionUuid: z.string(),
      credits: z.number().optional(),
      unitValue: z.number().optional(),
      unitName: z.string().optional(),
      contactUuid: z.string().optional(),
      contactEmail: z.string().optional(),
      creditBalance: z.number().optional(),
      shopUuid: z.string().optional(),
      shopName: z.string().optional(),
      createdAt: z.string().optional()
    })
  )
  .matches(
    event => (event as { eventType?: string } | null)?.eventType === 'credit_reception_created'
  )
  .map(async ({ input }) => {
    const reception = parseWithServiceError(
      receptionData,
      input.data,
      'Piggy sent an unexpected credit reception event.'
    ).credit_reception;
    return {
      type: input.eventType,
      id: input.eventUuid,
      output: {
        creditReceptionUuid: reception.uuid,
        credits: toNumber(reception.credits),
        unitValue: toNumber(reception.unit_value),
        unitName: reception.unit?.name ?? undefined,
        contactUuid: reception.contact?.uuid ?? undefined,
        contactEmail: reception.contact?.email ?? undefined,
        creditBalance: toNumber(reception.contact?.loyalty_balance?.balance),
        shopUuid: reception.business_profile?.uuid ?? undefined,
        shopName: reception.business_profile?.name ?? undefined,
        createdAt: reception.created_at ?? undefined
      }
    };
  })
  .build();
