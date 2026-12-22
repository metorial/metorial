import { Buffer } from 'node:buffer';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { webhookDigest } from '../lib/webhook-identity';
import { spec } from '../spec';

const registration = z.object({
  signingKey: z
    .string()
    .trim()
    .min(1)
    .describe('The signing key shown on the Alchemy webhook detail page.')
});

const eventSchema = z.object({
  webhookId: z.string(),
  eventId: z.string(),
  createdAt: z.string().nullable(),
  network: z.string().nullable(),
  index: z.number(),
  activity: z.record(z.string(), z.unknown())
});

const envelope = z.object({
  webhookId: z.string(),
  id: z.string().min(1),
  createdAt: z.string().nullish(),
  type: z.string(),
  event: z.record(z.string(), z.unknown())
});

export const addressActivityEvents = triggerGroup(spec, {
  key: 'address_activity',
  name: 'Address Activity',
  description: 'Transfers involving the addresses watched by an Alchemy webhook.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registration,
      fullConfigSchema: registration,
      async setup({ input }) {
        return {
          webhookSetupDocument: [
            '1. In the Alchemy dashboard, open **Data → Webhooks** and create an **Address Activity** webhook for the network and addresses to watch.',
            `2. Use \`${input.webhookUrl}\` as the webhook URL. This URL rejects test requests until setup is complete. If Alchemy requires a successful test before it creates the webhook, create it with the [Create Webhook API](https://www.alchemy.com/docs/data/webhooks/webhooks-api-endpoints/notify-api-endpoints/create-webhook) instead, using the Auth Token from the same Webhooks page.`,
            '3. Open the webhook detail page and copy its **Signing key**. Enter it here and in the optional **Webhook Signing Key** field of the Alchemy connection that should receive the events.',
            '4. Deliveries sent before this setup is complete are rejected. To stop them, delete or pause the webhook in Alchemy.'
          ].join('\n\n'),
          partialWebhookRegistrationPayload: {}
        };
      },
      async finish({ input }) {
        if (!input.webhookUrl.startsWith('https://'))
          throw createApiServiceError('Use an HTTPS destination for Alchemy webhooks.');
        return {
          webhookRegistrationPayload: parseWithServiceError(
            registration,
            {
              ...input.partialWebhookRegistrationPayload,
              ...input.userWebhookRegistrationPayload
            },
            'Enter the signing key of the Alchemy webhook.'
          )
        };
      }
    },
    async process(ctx) {
      const reject = (reason: string, status: number) =>
        skipWebhook(`alchemy_webhook_${reason}`, { status });
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      const request = ctx.input.request;
      if (request.method !== 'POST') return reject('method_invalid', 405);
      const raw = Buffer.from(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: saved.data.signingKey,
          payload: raw,
          signature: request.headers.get('x-alchemy-signature') ?? '',
          digest: 'hex'
        })
      )
        return reject('signature_invalid', 401);
      let body: unknown;
      try {
        body = JSON.parse(raw.toString('utf8'));
      } catch {
        return reject('json_invalid', 400);
      }
      const parsed = envelope.safeParse(body);
      if (!parsed.success) return reject('payload_invalid', 400);
      const { webhookId, id, createdAt, type, event } = parsed.data;
      if (type !== 'ADDRESS_ACTIVITY') return reject('event_unsupported', 200);
      const activity = z.array(z.record(z.string(), z.unknown())).safeParse(event.activity);
      if (!activity.success) return reject('activity_invalid', 400);
      const matchers = [{ webhookDigest: webhookDigest(saved.data.signingKey) }];
      return {
        events: activity.data.map((entry, index) => ({
          idempotencyKey: `${id}:${index}`,
          matchers,
          payload: {
            webhookId,
            eventId: id,
            createdAt: createdAt ?? null,
            network: typeof event.network === 'string' ? event.network : null,
            index,
            activity: entry
          }
        })),
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async ({ auth }) =>
    auth.webhookDigest ? [{ webhookDigest: auth.webhookDigest }] : []
  )
  .build();

const text = (value: unknown) => (typeof value === 'string' ? value : null);
const object = (value: unknown) =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {};

export const addressActivity = SlateTrigger.create(spec, {
  key: 'address_activity',
  name: 'Address Activity',
  description: 'A transfer involving a watched address was observed on chain.'
})
  .triggerGroup(addressActivityEvents)
  .input(eventSchema)
  .output(
    z.object({
      webhookId: z.string(),
      network: z.string().nullable(),
      transactionHash: z.string().nullable(),
      blockNumber: z.string().nullable(),
      fromAddress: z.string().nullable(),
      toAddress: z.string().nullable(),
      value: z.number().nullable(),
      asset: z.string().nullable(),
      category: z.string().nullable(),
      tokenId: z.string().nullable(),
      contractAddress: z.string().nullable(),
      removed: z.boolean().describe('True when a chain reorganization removed this transfer.'),
      activity: z.record(z.string(), z.unknown())
    })
  )
  .eventAttributes(['network', 'fromAddress', 'toAddress', 'asset', 'category'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => {
    const { activity } = input;
    return {
      type: 'address.activity',
      id: `${input.eventId}:${input.index}`,
      output: {
        webhookId: input.webhookId,
        network: input.network,
        transactionHash: text(activity.hash),
        blockNumber: text(activity.blockNum),
        fromAddress: text(activity.fromAddress),
        toAddress: text(activity.toAddress),
        value: typeof activity.value === 'number' ? activity.value : null,
        asset: text(activity.asset),
        category: text(activity.category),
        tokenId: text(activity.erc721TokenId),
        contractAddress: text(object(activity.rawContract).address),
        removed: object(activity.log).removed === true,
        activity
      }
    };
  })
  .build();
