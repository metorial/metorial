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
import { Client, normalizeCompanySlug } from '../lib/client';
import { spec } from '../spec';

const families = {
  cart: ['completed_checkout'],
  contract: ['archived', 'confirmed', 'created', 'signed', 'updated'],
  customer: ['archived', 'created', 'updated'],
  invoice: ['archived', 'created', 'finalized', 'revised', 'updated'],
  order: [
    'archived',
    'canceled',
    'reserved',
    'reverted',
    'saved_as_concept',
    'saved_as_draft',
    'started',
    'stopped',
    'updated'
  ],
  payment: ['completed'],
  quote: ['archived', 'confirmed', 'created', 'signed', 'updated']
} as const;
const subscriptions = Object.entries(families).flatMap(([family, actions]) =>
  actions.map(action => `${family}.${action}`)
);
const uuid = z.uuid();
const target = z.object({ slug: z.string().min(1), companyId: uuid });
const registration = target.extend({ endpointId: uuid, secret: z.string().min(1) });
const identifier = (value: z.infer<typeof target>) =>
  JSON.stringify([value.slug, value.companyId]);
const parse = <T extends z.ZodType>(schema: T, value: unknown, subject: string) =>
  parseWithServiceError(schema, value, `Invalid Booqable ${subject}.`);

const company = async (client: Client, companySlug: string) => {
  const { data } = parse(
    z.object({
      data: z.object({
        id: uuid,
        attributes: z.object({ name: z.string().optional() }).optional()
      })
    }),
    await client.getCompany(),
    'company response'
  );
  return {
    slug: normalizeCompanySlug(companySlug),
    companyId: data.id,
    name: data.attributes?.name
  };
};
const resource = 'webhook_endpoints';
const resultId = z.object({ data: z.object({ id: uuid }) });
const result = z.object({
  data: z.object({
    id: uuid,
    type: z.literal(resource),
    attributes: z.object({
      url: z.string(),
      version: z.literal(4),
      events: z.array(z.string()),
      secret: z.string().min(1)
    })
  })
});
const resourceData = z.object({ id: uuid }).passthrough();
const envelope = z.object({
  id: uuid,
  created_at: z.iso.datetime({ offset: true }),
  event: z.string(),
  resource_type: z.string(),
  data: resourceData
});
const eventSchema = envelope.extend({ companyId: uuid });
const rejects = (reason: string, status: number, headers?: Record<string, string>) =>
  skipWebhook(`booqable_webhook_${reason}`, { status, headers, body: '' });
const matches = (family: string, actions: readonly string[], payload: unknown) => {
  const parsed = eventSchema.safeParse(payload);
  return parsed.success && actions.some(action => parsed.data.event === `${family}.${action}`);
};

export const booqableEvents = triggerGroup(spec, {
  key: 'events',
  name: 'Booqable events',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw createApiServiceError('Invalid Booqable page token.');
        const { name, ...account } = await company(new Client(ctx.auth), ctx.auth.companySlug);
        return {
          targets: [
            {
              webhookTargetIdentifier: identifier(account),
              webhookTargetPayload: account,
              targetOwnership: 'multi_user',
              name: name ?? account.slug,
              metadata: { companyId: account.companyId }
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const saved = parse(target, ctx.input.webhookTargetPayload, 'webhook target');
        const client = new Client(ctx.auth);
        const account = await company(client, ctx.auth.companySlug);
        if (
          identifier(saved) !== identifier(account) ||
          identifier(saved) !== ctx.input.webhookTargetIdentifier
        ) {
          throw createApiServiceError(
            'The Booqable webhook target no longer matches the connected company.'
          );
        }
        const url = z.url({ protocol: /^https$/ }).safeParse(ctx.input.webhookUrl);
        if (!url.success)
          throw createApiServiceError('Booqable webhook delivery requires an HTTPS URL.');
        const created: unknown = await client.createResource(resource, resource, {
          url: url.data,
          version: 4,
          events: subscriptions
        });
        const checked = result.safeParse(created);
        if (
          !checked.success ||
          checked.data.data.attributes.url !== url.data ||
          checked.data.data.attributes.events.length !== subscriptions.length ||
          subscriptions.some(event => !checked.data?.data.attributes.events.includes(event))
        ) {
          const knownId = resultId.safeParse(created);
          if (knownId.success) await client.deleteResource(resource, knownId.data.data.id);
          throw createApiServiceError(
            'Booqable did not confirm the requested webhook configuration.'
          );
        }
        const { id, attributes } = checked.data.data;
        return {
          webhookRegistrationIdentifier: id,
          webhookRegistrationPayload: { ...saved, endpointId: id, secret: attributes.secret }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parse(
          registration,
          ctx.input.webhookRegistrationPayload,
          'webhook registration'
        );
        const client = new Client(ctx.auth);
        const account = await company(client, ctx.auth.companySlug);
        if (identifier(saved) !== identifier(account)) {
          throw createApiServiceError(
            'The connected company does not own this Booqable webhook.'
          );
        }
        try {
          await client.deleteResource(resource, saved.endpointId);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
          const listed = parse(
            z.object({ data: z.array(z.object({ id: uuid })) }),
            await client.listResource(resource, { filters: { 'id[eq]': saved.endpointId } }),
            'webhook endpoint list'
          );
          if (listed.data.length) throw error;
        }
      }
    },
    process: async ctx => {
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return rejects('registration_invalid', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST') return rejects('method_invalid', 405, { Allow: 'POST' });
      const signature = /^t=(\d{1,12}),v1=([a-f0-9]{64})$/.exec(
        request.headers.get('x-booqable-signature') ?? ''
      );
      if (!signature) return rejects('signature_invalid', 401);
      const [, timestamp, digest] = signature;
      if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300)
        return rejects('timestamp_stale', 401);
      const raw = Buffer.from(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: saved.data.secret,
          payload: Buffer.concat([Buffer.from(`${timestamp}.`), raw]),
          signature: digest ?? '',
          digest: 'hex'
        })
      )
        return rejects('signature_invalid', 401);
      let json: unknown;
      try {
        json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return rejects('json_invalid', 400);
      }
      const discriminator = z.object({ event: z.string() }).safeParse(json);
      if (!discriminator.success) return rejects('envelope_invalid', 400);
      const { event } = discriminator.data;
      if (!subscriptions.includes(event)) return rejects('event_unsupported', 200);
      const parsed = envelope.safeParse(json);
      if (!parsed.success) return rejects('envelope_invalid', 400);
      const family = event.split('.')[0];
      if (![family, `${family}s`].includes(parsed.data.resource_type)) {
        // Only the customers value is documented, so a signed delivery is not dropped over it.
        ctx.warn({ reason: 'booqable_webhook_resource_unexpected', message: event });
      }
      // The endpoint-specific signing secret binds resource deliveries to this company.
      return {
        events: [
          {
            payload: { ...parsed.data, companyId: saved.data.companyId },
            idempotencyKey: parsed.data.id,
            matchers: []
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  // Automatic webhook delivery routes by the target subscription.
  .routingMatchers(async () => [])
  .build();

const output = z.object({
  event: z.string(),
  companyId: uuid,
  resourceId: uuid,
  resourceType: z.string(),
  occurredAt: z.string(),
  data: resourceData
});

export const booqableTriggers = Object.entries(families).map(([family, actions]) =>
  SlateTrigger.create(spec, {
    key: `${family}_events`,
    name: `${family.replaceAll('_', ' ').replace(/^./, c => c.toUpperCase())} events`
  })
    .triggerGroup(booqableEvents)
    .input(eventSchema)
    .output(output)
    .eventAttributes(['event', 'companyId', 'resourceId'])
    .matches(payload => matches(family, actions, payload))
    .map(async ({ input }) => ({
      id: input.id,
      type: input.event,
      output: {
        event: input.event,
        companyId: input.companyId,
        resourceId: input.data.id,
        resourceType: input.resource_type,
        occurredAt: input.created_at,
        data: input.data
      }
    }))
    .build()
);
