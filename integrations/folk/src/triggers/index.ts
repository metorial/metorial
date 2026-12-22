import { createHash } from 'node:crypto';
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
import { Client, nextCursorFrom } from '../lib/client';
import { spec } from '../spec';

const hookId = z.string().regex(/^wbk_[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i);
const target = z.object({ credential: z.string().regex(/^[0-9a-f]{64}$/) });
const signatureSecret = z
  .string()
  .regex(
    /^whsec_(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{4}|[A-Za-z0-9+/]{3}=|[A-Za-z0-9+/]{2}==)$/
  );
const registration = target.extend({
  hookId,
  signatureSecret,
  // Registrations created before callback identity was saved still work with their original key.
  targetUrl: z.url({ protocol: /^https$/ }).optional()
});
const families = [
  { object: 'person', key: 'person_changed', name: 'Person Changed' },
  { object: 'company', key: 'company_changed', name: 'Company Changed' },
  { object: 'object', key: 'deal_changed', name: 'Deal Changed' }
] as const;
const actions = ['created', 'updated', 'deleted'] as const;
const subscribedEvents = families.flatMap(({ object }) =>
  actions.map(action => ({ eventType: `${object}.${action}` }))
);
const createdSchema = z.object({
  id: hookId,
  status: z.literal('active'),
  signingSecret: signatureSecret,
  targetUrl: z.string(),
  subscribedEvents: z.array(
    z.object({ eventType: z.string(), filter: z.record(z.string(), z.unknown()).optional() })
  )
});
const dataSchema = z.object({ id: z.string().min(1), url: z.string().min(1) }).passthrough();
const eventSchema = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  createdAt: z.string().min(1),
  source: z.string().min(1),
  data: dataSchema
});
const eventTypes = new Set(subscribedEvents.map(({ eventType }) => eventType));
const isDeal = (data: z.infer<typeof dataSchema>) => {
  try {
    const url = new URL(data.url);
    if (url.origin !== 'https://api.folk.app' || url.username || url.password) return false;
    const match = /^\/v1\/groups\/grp_[^/]+\/([^/]+)\/([^/]+)$/.exec(url.pathname);
    return (
      !!match &&
      decodeURIComponent(match[1]!) === 'Deals' &&
      decodeURIComponent(match[2]!) === data.id
    );
  } catch {
    return false;
  }
};
// Folk exposes no workspace ID. Target discovery is scoped by the key, but cleanup
// can prove access to a hook with its saved ID and callback URL.
const fingerprint = (token: string) => createHash('sha256').update(token.trim()).digest('hex');
const identifier = (credential: string) => `workspace:${credential}`;
const findListedWebhook = async (client: Client, id: string) => {
  let cursor: string | undefined;
  const seen = new Set<string>();
  for (let page = 0; page < 10; page++) {
    const listing = await client.listWebhooks(cursor);
    const hook = listing.items.find(item => item.id === id);
    if (hook) return hook;
    const next = nextCursorFrom(listing.pagination.nextLink);
    if (!next) return undefined;
    if (seen.has(next)) break;
    seen.add(next);
    cursor = next;
  }
  throw createApiServiceError('Folk did not return a complete webhook listing.');
};

export const crmEvents = triggerGroup(spec, {
  key: 'crm_events',
  name: 'CRM Events',
  description: 'Watch people, companies and deals in your Folk workspace.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw createApiServiceError('Invalid Folk target page token.');
        try {
          await new Client(ctx.auth).listWebhooks();
        } catch (error) {
          const status = getUpstreamErrorStatus(error);
          if (status === 403 || status === 404) return { targets: [], nextPageToken: null };
          throw error;
        }
        const credential = fingerprint(ctx.auth.token);
        return {
          targets: [
            {
              webhookTargetIdentifier: identifier(credential),
              webhookTargetPayload: { credential },
              targetOwnership: 'single_user',
              name: 'Folk workspace',
              metadata: {}
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const { credential } = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Folk webhook target.'
        );
        if (
          credential !== fingerprint(ctx.auth.token) ||
          identifier(credential) !== ctx.input.webhookTargetIdentifier
        )
          throw createApiServiceError(
            'The Folk webhook target no longer matches the workspace API key.'
          );
        const url = z.url({ protocol: /^https$/ }).safeParse(ctx.input.webhookUrl);
        if (!url.success || new URL(url.data).username || new URL(url.data).password)
          throw createApiServiceError(
            'Folk webhooks require an HTTPS URL without embedded credentials.'
          );
        const client = new Client(ctx.auth);
        const response = await client.createWebhook(
          {
            name: 'CRM events',
            targetUrl: ctx.input.webhookUrl,
            subscribedEvents
          },
          ctx.input.operationId
        );
        const recoverable = z.object({ id: hookId }).safeParse(response);
        const created = createdSchema.safeParse(response);
        if (
          !created.success ||
          created.data.targetUrl !== ctx.input.webhookUrl ||
          created.data.subscribedEvents.length !== eventTypes.size ||
          subscribedEvents.some(
            expected =>
              !created.data.subscribedEvents.some(
                actual =>
                  actual.eventType === expected.eventType &&
                  !Object.keys(actual.filter ?? {}).length
              )
          )
        ) {
          if (recoverable.success) await client.deleteWebhook(recoverable.data.id);
          throw createApiServiceError(
            'Folk did not confirm the requested webhook configuration.'
          );
        }
        return {
          webhookRegistrationIdentifier: created.data.id,
          webhookRegistrationPayload: {
            credential,
            hookId: created.data.id,
            signatureSecret: created.data.signingSecret,
            targetUrl: created.data.targetUrl
          }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Folk webhook.'
        );
        const client = new Client(ctx.auth);
        if (saved.credential !== fingerprint(ctx.auth.token)) {
          const listed = saved.targetUrl
            ? await findListedWebhook(client, saved.hookId)
            : undefined;
          if (!listed || listed.targetUrl !== saved.targetUrl)
            throw createApiServiceError(
              'The connected Folk API key could not confirm access to this webhook.'
            );
        }
        try {
          await client.deleteWebhook(saved.hookId);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
          if (await findListedWebhook(client, saved.hookId)) throw error;
        }
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (reason: string, status: number) => {
        const code = `folk_webhook_${reason}`;
        ctx.warn({ reason: code });
        return skipWebhook(code, {
          status,
          body: '',
          headers: status === 405 ? { Allow: 'POST' } : undefined
        });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST') return reject('method_invalid', 405);
      const id = request.headers.get('webhook-id');
      const time = request.headers.get('webhook-timestamp');
      const signatures = request.headers
        .get('webhook-signature')
        ?.split(/\s+/)
        .filter(value => /^v1,[A-Za-z0-9+/]{43}=$/.test(value));
      if (
        !id ||
        !/^[\w-]{1,256}$/.test(id) ||
        !time ||
        !/^\d{1,12}$/.test(time) ||
        !signatures?.length
      )
        return reject('signature_headers_invalid', 401);
      if (Math.abs(Date.now() / 1000 - Number(time)) > 300)
        return reject('signature_stale', 401);
      let raw: ArrayBuffer;
      try {
        raw = await request.arrayBuffer();
      } catch {
        return reject('body_invalid', 400);
      }
      const signed = Buffer.concat([Buffer.from(`${id}.${time}.`), Buffer.from(raw)]);
      const secret = Buffer.from(saved.data.signatureSecret.slice('whsec_'.length), 'base64');
      if (
        !signatures.some(signature =>
          verifyHmacSignature({
            secret,
            payload: signed,
            digest: 'base64',
            prefix: 'v1,',
            signature
          })
        )
      )
        return reject('signature_invalid', 401);
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return reject('body_invalid', 400);
      }
      const parsed = eventSchema.safeParse(body);
      if (!parsed.success) return reject('envelope_invalid', 400);
      const event = parsed.data;
      if (
        event.source !== `https://api.folk.app/v1/webhooks/${saved.data.hookId}` ||
        event.id !== id
      )
        return reject('identity_mismatch', 403);
      if (!eventTypes.has(event.type)) return reject('event_unsupported', 200);
      if (event.type.startsWith('object.') && !isDeal(event.data))
        return reject('event_unsupported', 200);
      return {
        events: [{ payload: event, matchers: [], idempotencyKey: id }],
        response: { status: 200, body: '' }
      };
    }
  })
  // Automatic webhooks route by the target subscription.
  .routingMatchers(async () => [])
  .build();

const outputSchema = z.object({
  eventId: z.string(),
  eventType: z.string(),
  resourceId: z.string(),
  resourceUrl: z.string(),
  createdAt: z.string(),
  details: dataSchema
});
export const crmTriggers = families.map(({ object, key, name }) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(crmEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['resourceId', 'eventType'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return (
        event.success &&
        actions.some(action => event.data.type === `${object}.${action}`) &&
        (object !== 'object' || isDeal(event.data.data))
      );
    })
    .map(async ({ input }) => ({
      id: input.id,
      type: input.type,
      output: {
        eventId: input.id,
        eventType: input.type,
        resourceId: input.data.id,
        resourceUrl: input.data.url,
        createdAt: input.createdAt,
        details: input.data
      }
    }))
    .build()
);
