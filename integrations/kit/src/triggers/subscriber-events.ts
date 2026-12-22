import { createHash } from 'node:crypto';
import {
  getUpstreamErrorStatus,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { kitServiceError } from '../lib/errors';
import { spec } from '../spec';

const types = ['subscriber.created', 'subscriber.unsubscribed'] as const;
const id = z.number().int().positive();
const account = z.object({ id, name: z.string().min(1) });
const httpsUrl = z.string().refine(value => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === 'https:' && !url.username && !url.password && !url.hash;
});
const target = z.object({ accountId: id });
const endpointId = z.object({ id });
const registration = target.extend({
  endpointId: id,
  url: httpsUrl,
  secret: z.string().startsWith('whsec_').min(7),
  credentialFingerprint: z.string().regex(/^[a-f0-9]{64}$/)
});
const eventBase = z.object({
  id: z.string().uuid(),
  type: z.string(),
  created: z.string().datetime(),
  data: z.object({}).passthrough()
});
const eventSchema = eventBase.extend({
  type: z.enum(types),
  data: z.object({
    subscriber: z.object({
      id,
      email_address: z.string().min(1),
      first_name: z.string().nullable().optional(),
      state: z.string().min(1)
    })
  })
});
const envelope = z.object({
  delivery_id: id,
  events: z.array(eventBase).min(1).max(100)
});
const output = z.object({
  subscriberId: id,
  emailAddress: z.string(),
  firstName: z.string().nullable(),
  state: z.string(),
  occurredAt: z.string()
});

const targetIdentifier = (accountId: number) => `kit:account:${accountId}`;
const fingerprint = (token: string) => createHash('sha256').update(token).digest('hex');
const getAccount = async (client: Client) => {
  const result = await client.getAccount();
  const parsed = account.safeParse(result?.account);
  if (!parsed.success) throw kitServiceError('Kit returned no valid account identity.');
  return parsed.data;
};

const reject = (reason: string, status: number) =>
  skipWebhook(`kit_webhook_${reason}`, {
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
        if (ctx.input.pageToken !== null) throw kitServiceError('Unexpected Kit page token.');
        const client = new Client(ctx.auth);
        const current = await getAccount(client);
        try {
          await client.listWebhookEndpoints({ per_page: 1 });
        } catch (error) {
          if ([403, 404].includes(getUpstreamErrorStatus(error) ?? 0)) {
            return { targets: [], nextPageToken: null, isPartial: true };
          }
          throw error;
        }
        return {
          targets: [
            {
              name: current.name,
              webhookTargetIdentifier: targetIdentifier(current.id),
              webhookTargetPayload: { accountId: current.id },
              metadata: { accountId: current.id },
              targetOwnership: 'single_user'
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const requested = target.safeParse(ctx.input.webhookTargetPayload);
        const url = httpsUrl.safeParse(ctx.input.webhookUrl);
        if (
          !requested.success ||
          !url.success ||
          ctx.input.webhookTargetIdentifier !== targetIdentifier(requested.data.accountId)
        ) {
          throw kitServiceError('Invalid Kit account target or webhook URL.');
        }
        const client = new Client(ctx.auth);
        const current = await getAccount(client);
        if (current.id !== requested.data.accountId)
          throw kitServiceError('Kit account changed.');
        const raw = await client.createWebhookEndpoint({ url: url.data, events: [...types] });
        const created = endpointId
          .extend({
            url: httpsUrl,
            status: z.literal('active'),
            secret: registration.shape.secret,
            events: z.array(z.enum(types)).length(types.length)
          })
          .safeParse(raw);
        if (
          !created.success ||
          created.data.url !== url.data ||
          !types.every(type => created.data.events.includes(type))
        ) {
          const createdId = endpointId.safeParse(raw);
          if (createdId.success) await client.deleteWebhookEndpoint(createdId.data.id);
          throw kitServiceError('Kit did not create the requested webhook endpoint.');
        }
        return {
          webhookRegistrationIdentifier: String(created.data.id),
          webhookRegistrationPayload: {
            accountId: current.id,
            endpointId: created.data.id,
            url: url.data,
            secret: created.data.secret,
            credentialFingerprint: fingerprint(ctx.auth.token)
          }
        };
      },
      webhookUnregister: async ctx => {
        const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
        if (!saved.success) throw kitServiceError('Invalid saved Kit webhook registration.');
        const client = new Client(ctx.auth);
        if ((await getAccount(client)).id !== saved.data.accountId) {
          throw kitServiceError('Kit account changed.');
        }
        try {
          const existing = endpointId
            .extend({ url: httpsUrl })
            .safeParse(await client.getWebhookEndpoint(saved.data.endpointId));
          if (
            !existing.success ||
            existing.data.id !== saved.data.endpointId ||
            existing.data.url !== saved.data.url
          ) {
            throw kitServiceError(
              'Kit webhook endpoint no longer matches the saved registration.'
            );
          }
          await client.deleteWebhookEndpoint(saved.data.endpointId);
        } catch (error) {
          // A different key or app on the same account may not see this endpoint.
          if (
            getUpstreamErrorStatus(error) !== 404 ||
            fingerprint(ctx.auth.token) !== saved.data.credentialFingerprint
          )
            throw error;
          const page = z.object({
            webhook_endpoints: z.array(endpointId),
            pagination: z.object({
              has_next_page: z.boolean(),
              end_cursor: z.string().min(1).nullable()
            })
          });
          const seen = new Set<string>();
          let after: string | undefined;
          for (let i = 0; i < 10; i++) {
            const listed = page.safeParse(
              await client.listWebhookEndpoints({ per_page: 500, after })
            );
            if (
              !listed.success ||
              listed.data.webhook_endpoints.some(hook => hook.id === saved.data.endpointId)
            ) {
              throw error;
            }
            if (!listed.data.pagination.has_next_page) return;
            const next = listed.data.pagination.end_cursor;
            if (!next || seen.has(next)) throw error;
            seen.add(next);
            after = next;
          }
          throw error;
        }
      }
    },
    process: async ctx => {
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      const request = ctx.input.request;
      if (request.method !== 'POST') return reject('method_invalid', 405);
      const parts = (request.headers.get('x-kit-signature') ?? '')
        .split(',')
        .map(p => p.trim());
      const times = parts.filter(p => p.startsWith('t='));
      const timestamp = times[0]?.slice(2);
      const signatures = parts.filter(p => p.startsWith('v1=')).map(p => p.slice(3));
      if (
        times.length !== 1 ||
        !timestamp ||
        !/^\d{1,12}$/.test(timestamp) ||
        !signatures.length ||
        signatures.some(s => !/^[a-f0-9]{64}$/.test(s))
      ) {
        return reject('signature_invalid', 401);
      }
      if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300)
        return reject('signature_stale', 401);
      const raw = Buffer.from(await request.arrayBuffer());
      const payload = Buffer.concat([Buffer.from(`${timestamp}.`), raw]);
      if (
        !signatures.some(signature =>
          verifyHmacSignature({
            signature,
            secret: saved.data.secret,
            payload,
            digest: 'hex'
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
      const parsed = envelope.safeParse(body);
      if (!parsed.success) return reject('body_invalid', 400);
      // The endpoint-specific secret binds delivery to the saved account; Kit sends no account ID.
      if (request.headers.get('x-kit-delivery') !== String(parsed.data.delivery_id)) {
        return reject('delivery_mismatch', 403);
      }
      const type = parsed.data.events[0]?.type;
      if (parsed.data.events.some(event => event.type !== type))
        return reject('body_invalid', 400);
      if (!types.some(supported => supported === type))
        return reject('event_unsupported', 200);
      const events = z.array(eventSchema).safeParse(parsed.data.events);
      if (!events.success) return reject('body_invalid', 400);
      const unique = new Map(events.data.map(event => [event.id, event]));
      return {
        // Automatic webhooks route by target subscription.
        events: [...unique.values()].map(event => ({
          payload: event,
          idempotencyKey: `${targetIdentifier(saved.data.accountId)}:${event.id}`,
          matchers: []
        })),
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async () => []) // Automatic webhooks route by target subscription.
  .build();

export const subscriberTriggers = [
  { type: types[0], key: 'subscriber_created', name: 'Subscriber Created' },
  { type: types[1], key: 'subscriber_unsubscribed', name: 'Subscriber Unsubscribed' }
].map(({ type, key, name }) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(subscriberEvents)
    .input(eventSchema)
    .output(output)
    .eventAttributes(['subscriberId', 'state'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.type === type;
    })
    .map(async ({ input }) => ({
      type: input.type,
      id: input.id,
      output: {
        subscriberId: input.data.subscriber.id,
        emailAddress: input.data.subscriber.email_address,
        firstName: input.data.subscriber.first_name ?? null,
        state: input.data.subscriber.state,
        occurredAt: input.created
      }
    }))
    .build()
);
