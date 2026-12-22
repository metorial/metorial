import { Buffer } from 'node:buffer';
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
import { ThanksIoClient } from '../lib/client';
import { spec } from '../spec';

const definitions = [
  { type: 'order.status_update', key: 'order_status_updated', name: 'Order Status Updated' },
  { type: 'order_item.delivered', key: 'mail_piece_delivered', name: 'Mail Piece Delivered' },
  { type: 'scans.scan_update', key: 'qr_code_scanned', name: 'QR Code Scanned' }
] as const;
const types = definitions.map(definition => definition.type);
const target = 'thanksio:account';
const registration = z.object({
  hooks: z.array(z.object({ id: z.number().int(), secret: z.string().min(1) }))
});
const createdHook = z.object({ id: z.number().int(), signing_secret: z.string().min(1) });
const envelope = z.object({
  event_type: z.string(),
  event_id: z.union([z.string().min(1), z.number()]),
  data: z.record(z.string(), z.unknown()),
  date_time: z.string().nullish()
});
const eventSchema = z.object({
  eventId: z.string(),
  eventType: z.enum(types),
  occurredAt: z.string().nullable(),
  orderId: z.string().nullable(),
  orderItemId: z.string().nullable(),
  data: z.record(z.string(), z.unknown())
});
const idValue = (value: unknown) =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : null;

const removeHooks = async (client: ThanksIoClient, ids: number[]) => {
  for (const id of ids) {
    try {
      await client.deleteWebhook(id);
    } catch (error) {
      if (getUpstreamErrorStatus(error) !== 404) throw error;
      const { data } = await client.listWebhooks();
      if (data.some(webhook => webhook.id === id)) throw error;
    }
  }
};

export const mailEvents = triggerGroup(spec, {
  key: 'mail_events',
  name: 'Mail Events',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw createApiServiceError('Unexpected Thanks.io page token.');
        return {
          targets: [
            {
              name: 'Thanks.io account',
              webhookTargetIdentifier: target,
              webhookTargetPayload: {},
              metadata: {},
              targetOwnership: 'single_user'
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const client = new ThanksIoClient(ctx.auth);
        const hooks: z.infer<typeof registration>['hooks'] = [];
        try {
          for (const type of types) {
            const hook = parseWithServiceError(
              createdHook,
              await client.createWebhook({ url: ctx.input.webhookUrl, type }),
              'Thanks.io did not return the created webhook and its signing secret.'
            );
            hooks.push({ id: hook.id, secret: hook.signing_secret });
          }
        } catch (error) {
          await removeHooks(
            client,
            hooks.map(hook => hook.id)
          );
          throw error;
        }
        return {
          webhookRegistrationIdentifier: hooks.map(hook => hook.id).join(','),
          webhookRegistrationPayload: { hooks }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Thanks.io webhook registration.'
        );
        await removeHooks(
          new ThanksIoClient(ctx.auth),
          saved.hooks.map(hook => hook.id)
        );
      }
    },
    process: async ctx => {
      const { request } = ctx.input;
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success)
        return skipWebhook('thanksio_webhook_registration_invalid', { status: 500 });
      if (request.method !== 'POST')
        return skipWebhook('thanksio_webhook_method_invalid', { status: 405 });
      const raw = Buffer.from(await request.arrayBuffer());
      const signature = request.headers.get('signature') ?? '';
      if (
        !saved.data.hooks.some(hook =>
          verifyHmacSignature({ secret: hook.secret, payload: raw, signature, digest: 'hex' })
        )
      )
        return skipWebhook('thanksio_webhook_signature_invalid', { status: 401 });
      let body: unknown;
      try {
        body = JSON.parse(raw.toString('utf8'));
      } catch {
        return skipWebhook('thanksio_webhook_body_invalid', { status: 400 });
      }
      const parsed = envelope.safeParse(body);
      if (!parsed.success)
        return skipWebhook('thanksio_webhook_body_invalid', { status: 400 });
      const type = types.find(candidate => candidate === parsed.data.event_type);
      if (!type) return skipWebhook('thanksio_webhook_event_unsupported', { status: 200 });
      const eventId = String(parsed.data.event_id);
      return {
        events: [
          {
            payload: {
              eventId,
              eventType: type,
              occurredAt: parsed.data.date_time ?? null,
              orderId: idValue(parsed.data.data['order.id']),
              orderItemId: idValue(parsed.data.data['order_item.id']),
              data: parsed.data.data
            },
            idempotencyKey: `${type}:${eventId}`,
            matchers: []
          }
        ],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async () => []) // Automatic webhooks route by target subscription.
  .build();

export const mailTriggers = definitions.map(({ type, key, name }) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(mailEvents)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['eventType', 'orderId'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.eventType === type;
    })
    .map(async ({ input }) => ({ type, id: input.eventId, output: input }))
    .build()
);
