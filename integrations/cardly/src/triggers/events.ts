import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { CardlyClient } from '../lib/client';
import { spec } from '../spec';

const definitions = [
  { type: 'contact.order.sent', key: 'card_sent', name: 'Card Sent' },
  { type: 'qrCode.scanned', key: 'qr_code_scanned', name: 'QR Code Scanned' },
  { type: 'giftCard.redeemed', key: 'gift_card_redeemed', name: 'Gift Card Redeemed' }
] as const;
const types = definitions.map(definition => definition.type);
const target = 'cardly:organisation';
const registration = z.object({
  hooks: z.array(
    z.object({ event: z.enum(types), id: z.string().min(1), secret: z.string().min(1) })
  )
});
const eventSchema = z.object({
  eventId: z.string(),
  eventType: z.enum(types),
  timestamp: z.string(),
  data: z.record(z.string(), z.unknown())
});
const envelope = z.object({
  id: z.string().min(1).optional(),
  timestamp: z.union([z.string().min(1), z.number()]),
  data: z.record(z.string(), z.unknown()),
  signatures: z.array(z.string()).min(1)
});

// Cardly signs the data member as it was encoded, so re-serializing would change the hash.
const rawMember = (text: string, name: string) => {
  let depth = 0;
  let key: string | undefined;
  let start: number | undefined;
  for (const match of text.matchAll(/"(?:\\.|[^"\\])*"|[{}[\]:,]/g)) {
    const token = match[0];
    if (depth === 1 && start !== undefined && (token === ',' || token === '}'))
      return text.slice(start, match.index).trim();
    if (token === '{' || token === '[') depth++;
    else if (token === '}' || token === ']') depth--;
    else if (depth === 1 && token === ':' && key === JSON.stringify(name))
      start = match.index + 1;
    else if (depth === 1 && token.startsWith('"')) key = token;
  }
};

const removeHooks = async (client: CardlyClient, ids: string[]) => {
  for (const id of ids) {
    try {
      await client.deleteWebhook(id);
    } catch (error) {
      if (getUpstreamErrorStatus(error) !== 404) throw error;
      const { webhooks } = await client.listWebhooks({ limit: 100 });
      if (webhooks.some(webhook => webhook.id === id)) throw error;
    }
  }
};

export const cardEvents = triggerGroup(spec, {
  key: 'card_events',
  name: 'Card Events',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw createApiServiceError('Unexpected Cardly page token.');
        return {
          targets: [
            {
              name: 'Cardly organisation',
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
        const client = new CardlyClient(ctx.auth);
        const hooks: z.infer<typeof registration>['hooks'] = [];
        const created: string[] = [];
        try {
          for (const event of types) {
            const url = new URL(ctx.input.webhookUrl);
            url.searchParams.set('event', event);
            const hook = await client.createWebhook({ url: url.toString(), events: [event] });
            created.push(hook.id);
            if (!hook.secret)
              throw createApiServiceError('Cardly did not return a webhook secret.');
            hooks.push({ event, id: hook.id, secret: hook.secret });
          }
        } catch (error) {
          await removeHooks(client, created);
          throw error;
        }
        return {
          webhookRegistrationIdentifier: created.join(','),
          webhookRegistrationPayload: { hooks }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Cardly webhook registration.'
        );
        await removeHooks(
          new CardlyClient(ctx.auth),
          saved.hooks.map(hook => hook.id)
        );
      }
    },
    process: async ctx => {
      const { request } = ctx.input;
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success)
        return skipWebhook('cardly_webhook_registration_invalid', { status: 500 });
      if (request.method !== 'POST')
        return skipWebhook('cardly_webhook_method_invalid', { status: 405 });
      const event = new URL(request.url).searchParams.get('event');
      const hook = saved.data.hooks.find(candidate => candidate.event === event);
      if (!hook) return skipWebhook('cardly_webhook_event_unsupported', { status: 200 });
      const text = await request.text();
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        return skipWebhook('cardly_webhook_body_invalid', { status: 400 });
      }
      const parsed = envelope.safeParse(body);
      const data = rawMember(text, 'data');
      if (!parsed.success || !data)
        return skipWebhook('cardly_webhook_body_invalid', { status: 400 });
      const signed = `${hook.secret}.${parsed.data.timestamp}.${data}`;
      const expected = createHash('md5').update(signed).digest('hex');
      if (
        !parsed.data.signatures.some(signature => timingSafeStringEqual(signature, expected))
      )
        return skipWebhook('cardly_webhook_signature_invalid', { status: 401 });
      const eventId =
        parsed.data.id ??
        createHash('sha256').update(`${parsed.data.timestamp}.${data}`).digest('hex');
      return {
        events: [
          {
            payload: {
              eventId,
              eventType: hook.event,
              timestamp: String(parsed.data.timestamp),
              data: parsed.data.data
            },
            idempotencyKey: `${hook.event}:${eventId}`,
            matchers: []
          }
        ],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async () => []) // Automatic webhooks route by target subscription.
  .build();

export const cardTriggers = definitions.map(({ type, key, name }) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(cardEvents)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['eventId', 'eventType'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.eventType === type;
    })
    .map(async ({ input }) => ({ type, id: input.eventId, output: input }))
    .build()
);
