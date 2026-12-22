import { createHash } from 'node:crypto';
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

const definitions = [
  [
    'inventory_levels.update',
    'inventory_levels_changed',
    'Inventory Levels Changed',
    'inventory_levels'
  ],
  ['items.update', 'items_changed', 'Items Changed', 'items'],
  ['customers.update', 'customers_changed', 'Customers Changed', 'customers'],
  ['receipts.update', 'receipts_changed', 'Receipts Changed', 'receipts'],
  ['shifts.create', 'shift_closed', 'Shift Closed', 'shifts']
] as const;
const eventType = z.enum(definitions.map(entry => entry[0]));
const providerId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const target = z.object({ merchantId: providerId, type: eventType });
const userDelivery = z.object({
  signingSecret: z
    .string()
    .min(1)
    .max(512)
    .describe('Client Secret of the connected Loyverse OAuth application.')
});
const receiver = z.url().refine(value => {
  const parsed = new URL(value);
  return parsed.protocol === 'https:' && !parsed.username && !parsed.password && !parsed.hash;
});
const delivery = userDelivery.extend({ url: receiver });
const hook = z.object({
  id: providerId,
  merchant_id: providerId,
  url: z.string(),
  type: z.string(),
  status: z.enum(['ENABLED', 'DISABLED'])
});
const hookList = z.array(hook).max(2000);
const saved = target.extend({
  hookId: providerId,
  webhookUrl: receiver,
  signingSecret: userDelivery.shape.signingSecret
});
const timestamp = z.iso.datetime({ offset: true });
const envelope = z.looseObject({
  merchant_id: providerId,
  type: z.string().min(1),
  created_at: timestamp
});
const rows = z.array(z.looseObject({})).min(1);
const output = z.object({
  eventId: z.string(),
  eventType,
  merchantId: providerId,
  createdAt: timestamp,
  resourceIds: z.array(z.string()),
  records: rows
});
type Target = z.infer<typeof target>;
const identifier = (merchantId: string, type: string) => JSON.stringify([merchantId, type]);
const route = (url: string, merchantId: string, type: string) =>
  `loyverse:${createHash('sha256').update(url).digest('hex')}:${identifier(merchantId, type)}`;
const merchant = async (client: Client) =>
  parseWithServiceError(
    z.object({ id: providerId }),
    await client.getMerchant(),
    'Loyverse returned an invalid merchant identity.'
  );
const subscriptions = async (client: Client) =>
  parseWithServiceError(
    hookList,
    await client.listTriggerWebhooks(),
    'Loyverse returned an invalid or oversized webhook list.'
  );
const endpoint = (url: string, merchantId: string) => {
  const parsed = new URL(url);
  parsed.searchParams.set('merchant', merchantId);
  return parsed.href;
};
const dayMs = 24 * 60 * 60 * 1000;

const decode = async (request: Request, secret: string, ageLimit: number) => {
  if (request.method !== 'POST') return { reason: 'invalid_method', status: 405 } as const;
  const signature = request.headers.get('x-loyverse-signature');
  if (!signature || !/^[a-f0-9]{40}$/.test(signature))
    return { reason: 'invalid_signature', status: 401 } as const;
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (
    !verifyHmacSignature({
      secret,
      signature,
      payload: bytes,
      algorithm: 'sha1',
      digest: 'hex'
    })
  ) {
    return { reason: 'invalid_signature', status: 401 } as const;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return { reason: 'invalid_json', status: 400 } as const;
  }
  const body = envelope.safeParse(raw);
  if (!body.success) return { reason: 'invalid_payload', status: 400 } as const;
  const elapsed = Date.now() - Date.parse(body.data.created_at);
  if (elapsed < -5 * 60 * 1000 || elapsed > ageLimit)
    return { reason: 'invalid_timestamp', status: 401 } as const;
  return { body: body.data, bytes } as const;
};

const checkHook = (entry: z.infer<typeof hook>, intended: Target, url: string) =>
  entry.merchant_id === intended.merchantId &&
  entry.type === intended.type &&
  entry.url === url;

export const activity = triggerGroup(spec, {
  key: 'activity',
  name: 'Loyverse Activity',
  eventSchema: output
})
  // The OAuth application's delivery URL routes by verified merchant + event.
  .routingMatchers(async () => [])
  .webhook({
    deliveryConfig: {
      userConfigSchema: userDelivery,
      fullConfigSchema: delivery,
      async setup({ input: { webhookUrl } }) {
        return {
          webhookSetupDocument: [
            'Select the Loyverse OAuth application used by your connections and enter its Client Secret from the Loyverse Developer Portal.',
            `Save this setup before enabling events. The delivery URL \`${webhookUrl}\` rejects requests until setup is complete.`,
            'Create the connection with OAuth and grant merchant read access plus access to the event resources. Webhooks are created automatically; personal access token webhooks are not signed and are not supported.'
          ].join('\n\n'),
          partialWebhookRegistrationPayload: { url: webhookUrl }
        };
      },
      async finish({ input }) {
        return {
          webhookRegistrationPayload: parseWithServiceError(
            delivery,
            {
              signingSecret: input.userWebhookRegistrationPayload?.signingSecret,
              url: input.webhookUrl
            },
            'Enter the Loyverse OAuth Client Secret and use the provided HTTPS delivery URL.'
          )
        };
      },
      async authenticate({ input }) {
        const config = delivery.safeParse(input.deliveryConfig);
        if (!config.success) return { rejected: { status: 500 } };
        const decoded = await decode(
          input.request,
          config.data.signingSecret,
          2 * dayMs + 5 * 60 * 1000
        );
        if (!decoded.body) return { rejected: { status: decoded.status } };
        const type = eventType.safeParse(decoded.body.type);
        return {
          routingKeys: type.success
            ? [route(config.data.url, decoded.body.merchant_id, type.data)]
            : []
        };
      }
    },
    autoRegistration: {
      async webhookTargetList({ auth, input }) {
        if (input.pageToken !== null)
          throw createApiServiceError('Invalid Loyverse merchant target page.');
        const { id } = await merchant(new Client(auth));
        return {
          targets: definitions.map(([type, , name]) => ({
            webhookTargetIdentifier: identifier(id, type),
            name,
            metadata: { merchantId: id, eventType: type },
            webhookTargetPayload: { merchantId: id, type },
            // Loyverse owns the hook by OAuth app, which can differ between connections.
            targetOwnership: 'single_user' as const
          })),
          nextPageToken: null
        };
      },
      async webhookRegister({ auth, input }) {
        const settings = parseWithServiceError(
          delivery,
          input.deliveryConfig,
          'Configure signed delivery for the Loyverse OAuth application first.'
        );
        const intended = parseWithServiceError(
          target,
          input.webhookTargetPayload,
          'Invalid Loyverse webhook target.'
        );
        const client = new Client(auth);
        const { id: merchantId } = await merchant(client);
        const { type } = intended;
        if (
          merchantId !== intended.merchantId ||
          input.webhookTargetIdentifier !== identifier(merchantId, type)
        ) {
          throw createApiServiceError(
            'The Loyverse merchant no longer matches the webhook target.'
          );
        }
        const webhookUrl = endpoint(settings.url, merchantId);
        const matching = (await subscriptions(client)).filter(entry =>
          checkHook(entry, intended, webhookUrl)
        );
        if (matching.length > 1)
          throw createApiServiceError(
            'Loyverse returned duplicate subscriptions for this callback.'
          );
        const existing = matching[0];
        let current = existing;
        if (!existing || existing.status !== 'ENABLED') {
          const result = await client.saveTriggerWebhook({
            ...(existing ? { id: existing.id } : {}),
            url: webhookUrl,
            type,
            status: 'ENABLED'
          });
          const validated = hook.safeParse(result);
          if (
            !validated.success ||
            !checkHook(validated.data, intended, webhookUrl) ||
            validated.data.status !== 'ENABLED' ||
            (existing && existing.id !== validated.data.id)
          ) {
            const createdId = z.object({ id: providerId }).safeParse(result);
            if (!existing && createdId.success)
              await client.deleteTriggerWebhook(createdId.data.id);
            throw createApiServiceError(
              'Loyverse returned an unexpected webhook registration.'
            );
          }
          current = validated.data;
        }
        if (!current)
          throw createApiServiceError('Loyverse did not return a webhook registration.');
        return {
          webhookRegistrationIdentifier: current.id,
          webhookRegistrationPayload: {
            ...intended,
            webhookUrl,
            hookId: current.id,
            signingSecret: settings.signingSecret
          },
          routingKeys: [route(settings.url, merchantId, type)]
        };
      },
      async webhookUnregister({ auth, input }) {
        const registration = parseWithServiceError(
          saved,
          input.webhookRegistrationPayload,
          'Invalid saved Loyverse webhook.'
        );
        const client = new Client(auth);
        const { id } = await merchant(client);
        if (id !== registration.merchantId)
          throw createApiServiceError(
            'The connection belongs to a different Loyverse merchant.'
          );
        const visible = (await subscriptions(client)).find(
          entry => entry.id === registration.hookId
        );
        if (!visible || !checkHook(visible, registration, registration.webhookUrl)) {
          // List visibility is app-scoped. Absence with another OAuth app is
          // not evidence that the original webhook was removed.
          throw createApiServiceError(
            'Could not confirm the Loyverse webhook with this OAuth connection.'
          );
        }
        const response = parseWithServiceError(
          z.object({ deleted_object_ids: z.array(providerId) }),
          await client.deleteTriggerWebhook(registration.hookId),
          'Loyverse did not confirm webhook removal.'
        );
        if (!response.deleted_object_ids.includes(registration.hookId)) {
          throw createApiServiceError('Loyverse did not confirm webhook removal.');
        }
      }
    },
    async process(ctx) {
      const reject = (reason: string, status: number) => {
        const code = `loyverse_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, {
          status,
          ...(status === 405 ? { headers: { Allow: 'POST' } } : {})
        });
      };
      const registration = saved.safeParse(ctx.input.webhookRegistrationPayload);
      if (!registration.success) return reject('invalid_registration', 500);
      const { signingSecret, merchantId, type } = registration.data;
      // Ingress limits the provider retry window to 48 hours. Allow a further
      // day here for queued processing of an already accepted delivery.
      const decoded = await decode(ctx.input.request, signingSecret, 3 * dayMs);
      if (!decoded.body) return reject(decoded.reason, decoded.status);
      if (decoded.body.merchant_id !== merchantId) return reject('identity_mismatch', 403);
      const resource = definitions.find(entry => entry[0] === decoded.body.type);
      if (!resource) return reject('unsupported_event', 200);
      if (resource[0] !== type) return reject('identity_mismatch', 403);
      const batch = rows.safeParse(decoded.body[resource[3]]);
      if (!batch.success) return reject('invalid_payload', 400);
      const resourceIds = batch.data
        .map(row => row.id ?? row.receipt_number ?? row.variant_id)
        .filter(
          (id): id is string | number => typeof id === 'string' || typeof id === 'number'
        )
        .map(String);
      const eventId = createHash('sha256').update(decoded.bytes).digest('hex');
      return {
        events: [
          {
            payload: {
              eventId,
              eventType: type,
              merchantId,
              createdAt: decoded.body.created_at,
              resourceIds,
              records: batch.data
            },
            idempotencyKey: eventId,
            matchers: []
          }
        ],
        response: { status: 200 }
      };
    }
  })
  .build();

export const activityTriggers = definitions.map(([type, key, name]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(activity)
    .input(output)
    .output(output)
    .eventAttributes(['merchantId', 'resourceIds'])
    .matches(payload => output.safeParse(payload).data?.eventType === type)
    .map(async ({ input }) => ({ type, id: input.eventId, output: input }))
    .build()
);
