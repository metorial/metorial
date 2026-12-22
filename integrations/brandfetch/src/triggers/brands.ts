import { randomUUID } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { BrandApiClient } from '../lib/client';
import { BrandWebhookClient } from '../lib/webhook-client';
import { spec } from '../spec';

const eventTypes = [
  [
    'brand.claimed',
    'brand_claimed',
    'Brand Claimed',
    'Triggers when a brand is claimed by its owner.'
  ],
  [
    'brand.deleted',
    'brand_deleted',
    'Brand Deleted',
    'Triggers when Brandfetch removes a brand.'
  ],
  [
    'brand.updated',
    'brand_updated',
    'Brand Updated',
    'Triggers when Brandfetch updates the brand’s data.'
  ],
  [
    'brand.rebranded',
    'brand_rebranded',
    'Brand Rebranded',
    'Triggers when a new logo and another identity element are detected.'
  ],
  [
    'brand.company.updated',
    'brand_company_updated',
    'Brand Company Updated',
    'Triggers when the brand’s company data changes.'
  ],
  [
    'brand.verified',
    'brand_verified',
    'Brand Verified',
    'Triggers when Brandfetch reviews a brand’s data.'
  ]
] as const;
const events = eventTypes.map(([type]) => type);
const typeSchema = z.enum(events);
const identifier = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const organizationSchema = z
  .string()
  .regex(/^urn:brandfetch:organization:[A-Za-z0-9_-]{1,128}$/);
const webhookUrnSchema = z
  .string()
  .regex(/^urn:brandfetch:organization:[A-Za-z0-9_-]{1,128}:webhook:[A-Za-z0-9_-]{1,128}$/);
const secretSchema = z.string().regex(/^whsec_[A-Za-z0-9+/]{2,}={0,2}$/);
const selectionSchema = z.object({
  brandId: identifier.describe('Brand ID returned by Get Brand or Search Brands.')
});
const targetSchema = selectionSchema.extend({
  organization: organizationSchema
});
const callbackUrlSchema = z.url({ protocol: /^https$/ }).refine(url => {
  const parsed = new URL(url);
  return !parsed.username && !parsed.password && !parsed.hash;
});
const registrationSchema = targetSchema
  .extend({
    webhook: webhookUrnSchema,
    url: callbackUrlSchema,
    secret: secretSchema
  })
  .refine(value => value.webhook.startsWith(`${value.organization}:webhook:`));
const brandSchema = z
  .object({
    id: identifier,
    name: z.string().nullable(),
    domain: z.string().min(1)
  })
  .passthrough();
const deliverySchema = z.object({
  type: z.string(),
  timestamp: z.iso.datetime({ offset: true }),
  webhook: webhookUrnSchema,
  test: z.literal(true).optional(),
  data: z.object({ urn: z.string(), object: brandSchema })
});
const outputSchema = z.object({
  brandId: identifier,
  brandUrn: z.string(),
  domain: z.string(),
  occurredAt: z.string(),
  brand: brandSchema
});
const eventSchema = outputSchema.extend({ messageId: z.string().min(1), type: typeSchema });
const targetId = (organization: string, brandId: string) => `${organization}:brand:${brandId}`;
const brandUrn = (brandId: string) => `urn:brandfetch:brand:${brandId}`;
const getOrganization = async (token: string) => {
  const { organization } = await new BrandApiClient(token).getViewer();
  return {
    name: organization?.name,
    urn: parseWithServiceError(
      organizationSchema,
      organization?.urn,
      'Brandfetch did not identify the connected organization.'
    )
  };
};
const reject = (reason: string, status: number) =>
  skipWebhook(`brandfetch_webhook_${reason}`, {
    status,
    body: '',
    ...(status === 405 && { headers: { Allow: 'POST' } })
  });

export let brandEvents = triggerGroup(spec, {
  key: 'brand_events',
  name: 'Brand Events',
  description: 'Receives changes to a selected brand from Brandfetch.',
  selectionSchema,
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ({ input, auth }) => {
        if (input.pageToken !== null)
          throw createApiServiceError('Brandfetch brand discovery does not page.');
        const { brandId } = parseWithServiceError(
          selectionSchema,
          input.selection,
          'Choose the Brandfetch brand ID to watch.'
        );
        const organization = await getOrganization(auth.token);
        return {
          targets: [
            {
              webhookTargetIdentifier: targetId(organization.urn, brandId),
              webhookTargetPayload: { organization: organization.urn, brandId },
              targetOwnership: 'multi_user',
              name: `Brand ${brandId}`,
              metadata: { brandId }
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const { input, auth } = ctx;
        const { organization, brandId } = parseWithServiceError(
          targetSchema,
          input.webhookTargetPayload,
          'The Brandfetch target is invalid.'
        );
        const selection = parseWithServiceError(
          selectionSchema,
          input.selection,
          'Choose the Brandfetch brand ID to watch.'
        );
        const url = parseWithServiceError(
          callbackUrlSchema,
          input.webhookUrl,
          'Brandfetch requires an HTTPS callback URL.'
        );
        if (
          input.webhookTargetIdentifier !== targetId(organization, brandId) ||
          selection.brandId !== brandId ||
          (await getOrganization(auth.token)).urn !== organization
        )
          throw createApiServiceError(
            'The Brandfetch connection no longer matches the selected brand target.'
          );
        const client = new BrandWebhookClient(auth.token);
        const description = `Brand change notifications ${randomUUID()}`;
        const safeUrn = (urn: string) =>
          webhookUrnSchema.safeParse(urn).success &&
          urn.startsWith(`${organization}:webhook:`);
        const findOwnedWebhook = async () => {
          const matches = (await client.listWebhookIdentities()).filter(
            hook => hook.url === url && hook.description === description
          );
          const match = matches[0];
          return matches.length === 1 && match && safeUrn(match.urn) ? match.urn : undefined;
        };
        let webhook: string;
        let ownedWebhook: string | undefined;
        try {
          webhook = await client.createWebhook(url, events, description);
          if (!safeUrn(webhook)) {
            throw createApiServiceError(
              'Brandfetch returned an invalid or foreign webhook URN.'
            );
          }
        } catch (error) {
          try {
            ownedWebhook = await findOwnedWebhook();
          } catch {
            // An inaccessible or incomplete listing cannot establish ownership.
          }
          if (!ownedWebhook) {
            ctx.warn({
              reason: 'brandfetch_webhook_create_unconfirmed',
              message: `Could not reconcile Brandfetch webhook creation (${description}).`
            });
            throw error;
          }
          webhook = ownedWebhook;
        }
        try {
          const created = await client.getWebhook(webhook);
          if (
            !created ||
            created.urn !== webhook ||
            created.url !== url ||
            created.description !== description
          ) {
            throw createApiServiceError(
              'Brandfetch did not confirm the created webhook identity.'
            );
          }
          ownedWebhook = webhook;
          if (
            !created.enabled ||
            created.events.length !== events.length ||
            !events.every(type => created.events.includes(type)) ||
            created.subscriptions.totalCount !== 0
          ) {
            throw createApiServiceError(
              'Brandfetch did not create the requested webhook configuration.'
            );
          }
          const saved = parseWithServiceError(
            registrationSchema,
            {
              organization,
              brandId,
              webhook,
              secret: created.secret,
              url
            },
            'Brandfetch returned an invalid webhook signing secret.'
          );
          const subscription = brandUrn(brandId);
          await client.subscribeWebhook(webhook, subscription);
          const configured = await client.getWebhook(webhook);
          if (
            !configured ||
            configured.subscriptions.totalCount !== 1 ||
            configured.subscriptions.nodes[0] !== subscription
          ) {
            throw createApiServiceError(
              'Brandfetch did not verify the selected brand subscription.'
            );
          }
          return {
            webhookRegistrationIdentifier: webhook,
            webhookRegistrationPayload: saved
          };
        } catch (error) {
          try {
            ownedWebhook ??= await findOwnedWebhook();
            if (!ownedWebhook) {
              throw createApiServiceError(
                'Could not establish ownership of the Brandfetch webhook.'
              );
            }
            await client.deleteWebhook(ownedWebhook);
          } catch {
            ctx.warn({
              reason: 'brandfetch_webhook_rollback_failed',
              message: `Could not confirm removal of the Brandfetch webhook (${description}).`
            });
          }
          throw error;
        }
      },
      webhookUnregister: async ({ input, auth }) => {
        const saved = parseWithServiceError(
          registrationSchema,
          input.webhookRegistrationPayload,
          'The saved Brandfetch registration is invalid.'
        );
        if ((await getOrganization(auth.token)).urn !== saved.organization) {
          throw createApiServiceError(
            'The Brandfetch connection does not match the registered organization.'
          );
        }
        const client = new BrandWebhookClient(auth.token);
        const remote = await client.getWebhook(saved.webhook);
        if (!remote) {
          if (await client.confirmsWebhookAbsent(saved.webhook)) return;
          throw createApiServiceError(
            'The Brandfetch webhook could not be verified as removed.'
          );
        }
        if (remote.urn !== saved.webhook || remote.url !== saved.url) {
          throw createApiServiceError(
            'The Brandfetch webhook no longer matches its saved configuration.'
          );
        }
        try {
          await client.deleteWebhook(saved.webhook);
        } catch (error) {
          if (!(await client.confirmsWebhookAbsent(saved.webhook))) throw error;
        }
      }
    },
    process: async ({ input }) => {
      const saved = registrationSchema.safeParse(input.webhookRegistrationPayload);
      if (!saved.success) return reject('invalid_registration', 500);
      const request = input.request;
      if (request.method !== 'POST') return reject('method_not_allowed', 405);
      const messageId = request.headers.get('webhook-id');
      const timestamp = request.headers.get('webhook-timestamp');
      const signatures = request.headers.get('webhook-signature')?.split(' ') ?? [];
      if (
        !messageId ||
        !/^[A-Za-z0-9:_-]{1,256}$/.test(messageId) ||
        !timestamp ||
        !/^\d{1,12}$/.test(timestamp) ||
        !signatures.some(signature => /^v1,[A-Za-z0-9+/]{43}=$/.test(signature))
      ) {
        return reject('invalid_signature_headers', 400);
      }
      if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300)
        return reject('stale_timestamp', 400);
      const body = Buffer.from(await request.arrayBuffer());
      const payload = Buffer.concat([Buffer.from(`${messageId}.${timestamp}.`), body]);
      const secret = Buffer.from(saved.data.secret.slice('whsec_'.length), 'base64');
      if (
        !signatures.some(signature =>
          verifyHmacSignature({
            secret,
            payload,
            digest: 'base64',
            prefix: 'v1,',
            signature
          })
        )
      )
        return reject('invalid_signature', 400);
      let raw: unknown;
      try {
        raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
      } catch {
        return reject('invalid_body', 400);
      }
      const delivery = deliverySchema.safeParse(raw);
      if (!delivery.success) return reject('invalid_envelope', 400);
      const { data, webhook, test } = delivery.data;
      if (webhook !== saved.data.webhook) return reject('wrong_webhook', 403);
      if (test) return { events: [], response: { status: 204, body: null } };
      if (data.urn !== brandUrn(saved.data.brandId) || data.object.id !== saved.data.brandId) {
        return reject('wrong_brand', 403);
      }
      const type = typeSchema.safeParse(delivery.data.type);
      if (!type.success) return reject('unsupported_event', 200);
      return {
        events: [
          {
            payload: {
              type: type.data,
              messageId,
              brandId: data.object.id,
              brandUrn: data.urn,
              domain: data.object.domain,
              occurredAt: delivery.data.timestamp,
              brand: data.object
            },
            matchers: [],
            idempotencyKey: messageId
          }
        ],
        response: { status: 204, body: null }
      };
    }
  })
  // Automatic delivery is routed through the saved brand subscription.
  .routingMatchers(async () => [])
  .build();

export let brandTriggers = eventTypes.map(([type, key, name, description]) =>
  SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(brandEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['brandId', 'domain'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return event.success && event.data.type === type;
    })
    .map(async ({ input: { type, messageId, ...output } }) => ({
      type,
      id: messageId,
      output
    }))
    .build()
);
