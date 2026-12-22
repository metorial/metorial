import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const kinds = ['subscribed', 'modified', 'deactivated'] as const;

const targetSchema = z.object({ listId: z.string().min(1) });
const registrationSchema = targetSchema.extend({
  hooks: z
    .array(
      z.object({ webhookId: z.string(), event: z.enum(kinds), secret: z.string().min(1) })
    )
    .min(1)
});
const memberSchema = z
  .object({
    member_id: z.string(),
    list_id: z.string(),
    email: z.string().nullish(),
    state: z.string().nullish(),
    custom_fields: z.unknown()
  })
  .passthrough();
const itemSchema = z.object({
  type: z.literal('member'),
  event: z.enum(kinds),
  data: memberSchema,
  info: z
    .object({
      date_event: z.string().nullish(),
      action: z.string().nullish(),
      source: z.string().nullish()
    })
    .nullish()
});
const eventSchema = itemSchema.extend({ eventId: z.string() });
const output = z.object({
  memberId: z.string(),
  listId: z.string(),
  email: z.string().nullable(),
  state: z.string().nullable(),
  customFields: z.unknown(),
  action: z.string().nullable(),
  source: z.string().nullable(),
  occurredAt: z.string().nullable()
});

const targetIdentifier = (listId: string) => `laposta:list:${listId}`;

const reject = (reason: string, status: number) =>
  skipWebhook(`laposta_webhook_${reason}`, {
    status,
    ...(status === 405 ? { headers: { Allow: 'POST' } } : {})
  });

export const subscriberEvents = triggerGroup(spec, {
  key: 'subscriber_events',
  name: 'Subscriber Events',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw createApiServiceError('Unexpected Laposta page token.');
        const lists = await new Client(ctx.auth).getLists();
        return {
          targets: lists.map(({ list }) => ({
            name: list.name,
            webhookTargetIdentifier: targetIdentifier(list.list_id),
            webhookTargetPayload: { listId: list.list_id },
            metadata: { listId: list.list_id },
            targetOwnership: 'single_user' as const
          })),
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const { listId } = parseWithServiceError(
          targetSchema,
          ctx.input.webhookTargetPayload,
          'Invalid Laposta list target.'
        );
        const url = ctx.input.webhookUrl;
        if (
          ctx.input.webhookTargetIdentifier !== targetIdentifier(listId) ||
          !url.startsWith('https://')
        )
          throw createApiServiceError('Invalid Laposta list target or webhook URL.');
        const client = new Client(ctx.auth);
        const hooks: z.infer<typeof registrationSchema>['hooks'] = [];
        const created: string[] = [];
        try {
          for (const event of kinds) {
            const { webhook } = await client.createWebhook({
              listId,
              event,
              url,
              blocked: false
            });
            created.push(webhook.webhook_id);
            if (
              webhook.url !== url ||
              webhook.event !== event ||
              webhook.list_id !== listId ||
              !webhook.secret
            )
              throw createApiServiceError('Laposta did not create the requested webhook.');
            hooks.push({ webhookId: webhook.webhook_id, event, secret: webhook.secret });
          }
        } catch (error) {
          for (const webhookId of created) await client.deleteWebhook(webhookId, listId);
          throw error;
        }
        return {
          webhookRegistrationIdentifier: hooks.map(hook => hook.webhookId).join(','),
          webhookRegistrationPayload: { listId, hooks }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registrationSchema,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Laposta webhook registration.'
        );
        const client = new Client(ctx.auth);
        const existing = new Set(
          (await client.getWebhooks(saved.listId)).map(({ webhook }) => webhook.webhook_id)
        );
        for (const hook of saved.hooks)
          if (existing.has(hook.webhookId))
            await client.deleteWebhook(hook.webhookId, saved.listId);
      }
    },
    process: async ctx => {
      const saved = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      const request = ctx.input.request;
      if (request.method !== 'POST') return reject('method_invalid', 405);
      const signature = (request.headers.get('x-laposta-signature') ?? '').replace(
        /^sha256=/,
        ''
      );
      if (!/^[a-f0-9]{64}$/i.test(signature)) return reject('signature_invalid', 401);
      const raw = Buffer.from(await request.arrayBuffer());
      const hook = saved.data.hooks.find(({ secret }) =>
        verifyHmacSignature({
          signature: signature.toLowerCase(),
          secret,
          payload: raw,
          digest: 'hex'
        })
      );
      if (!hook) return reject('signature_invalid', 401);
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return reject('body_invalid', 400);
      }
      const envelope = z.object({ data: z.array(z.unknown()) }).safeParse(body);
      if (!envelope.success) return reject('body_invalid', 400);
      const events = [];
      for (const value of envelope.data.data) {
        const item = itemSchema.safeParse(value);
        if (!item.success) {
          ctx.warn({
            message: 'Ignored an unrecognized Laposta event.',
            reason: 'laposta_webhook_event_unrecognized'
          });
          continue;
        }
        if (item.data.data.list_id !== saved.data.listId) return reject('list_mismatch', 403);
        const eventId = `${saved.data.listId}:${seenEntryKey(JSON.stringify(value))}`;
        events.push({
          payload: { ...item.data, eventId },
          idempotencyKey: eventId,
          // Automatic webhooks route by target subscription.
          matchers: []
        });
      }
      return { events, response: { status: 200 } };
    }
  })
  .routingMatchers(async () => []) // Automatic webhooks route by target subscription.
  .build();

export const subscriberTriggers = [
  {
    kind: 'subscribed',
    name: 'Subscriber Added',
    description: 'A contact subscribes or resubscribes to a list.'
  },
  {
    kind: 'modified',
    name: 'Subscriber Updated',
    description: 'The details of a subscriber change.'
  },
  {
    kind: 'deactivated',
    name: 'Subscriber Removed',
    description: 'A subscriber unsubscribes, is deleted, or hard bounces.'
  }
].map(({ kind, name, description }) =>
  SlateTrigger.create(spec, { key: `subscriber_${kind}`, name, description })
    .triggerGroup(subscriberEvents)
    .input(eventSchema)
    .output(output)
    .eventAttributes(['listId', 'memberId', 'action'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.event === kind;
    })
    .map(async ({ input }) => ({
      type: `subscriber.${input.event}`,
      id: input.eventId,
      output: {
        memberId: input.data.member_id,
        listId: input.data.list_id,
        email: input.data.email ?? null,
        state: input.data.state ?? null,
        customFields: input.data.custom_fields ?? null,
        action: input.info?.action ?? null,
        source: input.info?.source ?? null,
        occurredAt: input.info?.date_event ?? null
      }
    }))
    .build()
);
