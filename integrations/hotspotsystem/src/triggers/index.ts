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
  ['customer.create', 'customer_created', 'Customer Created'],
  ['subscriber.create', 'subscriber_created', 'Newsletter Subscriber Created'],
  ['transaction.paid.create', 'paid_transaction_created', 'Paid Transaction Created'],
  ['transaction.voucher.create', 'voucher_transaction_created', 'Voucher Transaction Created'],
  ['transaction.mac.create', 'mac_transaction_created', 'MAC Transaction Created'],
  ['transaction.social.create', 'social_transaction_created', 'Social Transaction Created']
] as const;
const eventType = z.enum(definitions.map(entry => entry[0]));
const resourceId = z.union([z.string().min(1).max(128), z.number().safe()]);
const operator = z.string().trim().min(1).max(128);
const config = z.object({
  operator: operator.describe('Operator username returned by Verify Credentials.'),
  subscriptions: z
    .array(
      z.object({
        type: eventType,
        locationId: z.string().trim().min(1).max(128),
        signingKey: z.string().trim().min(1).max(512)
      })
    )
    .min(1)
    .max(30)
    .refine(rows => new Set(rows.map(row => row.signingKey)).size === rows.length, {
      message: 'Enter the distinct signing key generated for each HotspotSystem webhook.'
    })
});
const row = z.looseObject({
  id: resourceId,
  location_id: resourceId.nullish(),
  operator: operator.nullish(),
  registered_at: z.string().nullish(),
  action_date_gmt: z.string().nullish()
});
const output = z.object({
  eventType,
  operator,
  locationId: z.string(),
  resourceId: z.string(),
  occurredAt: z.string().nullable(),
  data: row
});
const matcher = (operator: string, locationId: string) => ({ operator, locationId });
const eventId = (value: z.infer<typeof output>) =>
  JSON.stringify([value.operator, value.locationId, value.eventType, value.resourceId]);

export const activity = triggerGroup(spec, {
  key: 'activity',
  name: 'Hotspot Activity',
  eventSchema: output
})
  .routingMatchers(async ({ auth }) => {
    const client = new Client(auth);
    const { data: owner } = await client.getMe();
    const identity = parseWithServiceError(
      operator,
      owner.operator,
      'HotspotSystem returned an invalid operator.'
    );
    const {
      data: { items }
    } = await client.getLocationOptions();
    const ids = [...new Set(items.map(item => String(item.id)))];
    if (ids.length > 500) {
      throw createApiServiceError(
        'HotspotSystem returned more than 500 locations for this operator.'
      );
    }
    return ids.map(id => matcher(identity, id));
  })
  .webhook({
    manualRegistration: {
      userConfigSchema: config,
      fullConfigSchema: config,
      async setup({ input: { webhookUrl } }) {
        return {
          webhookSetupDocument: [
            'Run Verify Credentials for the connected operator username and List Locations for the location ID.',
            `In the HotspotSystem Control Center, open **Tools & Settings → Webhooks**. Add one webhook per desired event and location, using \`${webhookUrl}\` as the callback URL.`,
            'For each webhook, record its newly generated key, event and location ID and enter them here. Do not send test events until setup is complete; deliveries to the URL are rejected until then.',
            'Use each key only for its own webhook. Remove the webhooks in HotspotSystem when you stop using them.'
          ].join('\n\n'),
          partialWebhookRegistrationPayload: {}
        };
      },
      async finish({ input }) {
        return {
          webhookRegistrationPayload: parseWithServiceError(
            config,
            input.userWebhookRegistrationPayload,
            'Enter the operator and a distinct signing key for each HotspotSystem event and location.'
          )
        };
      }
    },
    async process(ctx) {
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `hotspotsystem_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers });
      };
      const saved = config.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('invalid_registration', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST') return reject('invalid_method', 405, { Allow: 'POST' });
      // The reference names the HTTP_ form, which PHP also uses for an X-Hotspotsystem-* header.
      const signature =
        request.headers.get('HTTP_X_HOTSPOTSYSTEM_HMAC_SHA256') ??
        request.headers.get('X-Hotspotsystem-Hmac-Sha256');
      if (!signature || !/^[A-Za-z0-9+/]{43}=$/.test(signature))
        return reject('invalid_signature', 401);
      const bytes = new Uint8Array(await request.arrayBuffer());
      const subscription = saved.data.subscriptions.find(({ signingKey }) =>
        verifyHmacSignature({
          secret: signingKey,
          payload: bytes,
          signature,
          digest: 'base64'
        })
      );
      if (!subscription) return reject('invalid_signature', 401);
      let raw: unknown;
      try {
        raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      } catch {
        return reject('invalid_json', 400);
      }
      const body = row.safeParse(raw);
      if (!body.success) return reject('invalid_payload', 400);
      const { operator: owner } = saved.data;
      const { type, locationId } = subscription;
      // Customer/subscriber payloads need not carry the location or event type.
      // The provider-generated per-hook signing key binds those identities.
      if (
        (body.data.location_id != null && String(body.data.location_id) !== locationId) ||
        (body.data.operator != null && body.data.operator !== owner)
      ) {
        return reject('identity_mismatch', 403);
      }
      const payload = {
        eventType: type,
        operator: owner,
        locationId,
        resourceId: String(body.data.id),
        occurredAt: body.data.action_date_gmt ?? body.data.registered_at ?? null,
        data: body.data
      };
      return {
        events: [
          { payload, idempotencyKey: eventId(payload), matchers: [matcher(owner, locationId)] }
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
    .eventAttributes(['locationId', 'resourceId'])
    .matches(payload => output.safeParse(payload).data?.eventType === type)
    .map(async ({ input }) => ({ type, id: eventId(input), output: input }))
    .build()
);
