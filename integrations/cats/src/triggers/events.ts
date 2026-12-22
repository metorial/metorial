import { randomBytes, randomUUID } from 'node:crypto';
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
import { Client } from '../lib/client';
import { requiredId } from '../lib/response';
import { spec } from '../spec';

const families = {
  candidate: ['created', 'updated', 'deleted'],
  job: ['created', 'updated', 'deleted', 'status_changed'],
  contact: ['created', 'updated', 'deleted', 'status_changed'],
  company: ['created', 'updated', 'deleted', 'status_changed'],
  activity: ['created', 'updated', 'deleted'],
  user: ['created', 'updated', 'deleted'],
  pipeline: ['created', 'deleted', 'status_changed']
} as const;
const eventTypes = new Set(
  Object.entries(families).flatMap(([family, actions]) =>
    actions.map(action => `${family}.${action}`)
  )
);
const targetSchema = z.object({ siteId: z.string().regex(/^[1-9]\d*$/) });
const secureUrl = z.url({ protocol: /^https$/ }).refine(url => {
  const parsed = new URL(url);
  return !parsed.username && !parsed.password && !parsed.hash;
});
const savedSchema = targetSchema
  .extend({
    url: secureUrl,
    secret: z.string().regex(/^[a-f0-9]{64}$/),
    hooks: z
      .array(
        z.object({
          id: z.string().regex(/^[1-9]\d*$/),
          event: z.string().refine(event => eventTypes.has(event))
        })
      )
      .length(eventTypes.size)
  })
  .refine(
    value =>
      new Set(value.hooks.map(hook => hook.id)).size === eventTypes.size &&
      new Set(value.hooks.map(hook => hook.event)).size === eventTypes.size
  );
const siteTarget = (siteId: string) => `site:${siteId}`;
const upstreamHookSchema = z.object({
  id: z.int().positive(),
  event: z.string(),
  target_url: z.string()
});
const hookListSchema = z.object({
  count: z.int().nonnegative(),
  total: z.int().nonnegative(),
  _embedded: z.object({ webhooks: z.array(upstreamHookSchema).max(100).optional() }).optional()
});
const outputSchema = z.object({
  event: z.string().refine(event => eventTypes.has(event)),
  recordId: z.int().positive(),
  previousStatusId: z.int().positive().nullable(),
  newStatusId: z.int().positive().nullable(),
  links: z.record(z.string(), z.unknown()).optional(),
  embedded: z.record(z.string(), z.unknown()).optional()
});
const eventSchema = outputSchema.extend({ requestId: z.string().min(1) });
const recordIdSchema = z.int().positive();
const deliverySchema = z
  .object({
    event: z.string(),
    previous_status_id: recordIdSchema.nullish(),
    new_status_id: recordIdSchema.nullish(),
    _links: z.record(z.string(), z.unknown()).optional(),
    _embedded: z.record(z.string(), z.unknown()).optional()
  })
  .passthrough();
type Hook = z.infer<typeof savedSchema>['hooks'][number];

const listAllHooks = async (client: Client) => {
  const found = new Map<number, z.infer<typeof upstreamHookSchema>>();
  let total: number | undefined;
  for (let page = 1; page <= 25; page++) {
    const result = parseWithServiceError(
      hookListSchema,
      await client.listWebhooks(page),
      'CATS returned an invalid webhook list.'
    );
    total ??= result.total;
    const hooks = result._embedded?.webhooks ?? [];
    if (result.total !== total || total > 2500 || hooks.length !== result.count) break;
    for (const hook of hooks) {
      if (found.has(hook.id))
        throw createApiServiceError('The CATS webhook list changed while paging.');
      found.set(hook.id, hook);
    }
    if (found.size === total) return found;
    if (!hooks.length || found.size > total) break;
  }
  throw createApiServiceError('CATS did not return a complete webhook list.');
};

const pruneHook = async (client: Client, hook: Hook, url: string) => {
  const remote = parseWithServiceError(
    upstreamHookSchema,
    await client.getWebhook(hook.id),
    'CATS returned an invalid webhook.'
  );
  if (
    String(remote.id) !== hook.id ||
    remote.target_url !== url ||
    remote.event !== hook.event
  ) {
    throw createApiServiceError('The CATS webhook no longer matches its saved configuration.');
  }
  await client.deleteWebhook(hook.id);
};

const reject = (reason: string, status: number) =>
  skipWebhook(`cats_webhook_${reason}`, {
    status,
    body: '',
    ...(status === 405 && { headers: { Allow: 'POST' } })
  });

export let recordEvents = triggerGroup(spec, {
  key: 'record_events',
  name: 'CATS Record Events',
  description: 'Receives changes to recruiting records in the connected CATS site.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ({ input, auth }) => {
        if (input.pageToken !== null)
          throw createApiServiceError('CATS does not page site discovery.');
        const site = await new Client({ token: auth.token }).getSite();
        const siteId = requiredId(site?.id, 'site');
        return {
          targets: [
            {
              webhookTargetIdentifier: siteTarget(siteId),
              webhookTargetPayload: { siteId },
              targetOwnership: 'single_user',
              name: typeof site?.subdomain === 'string' ? site.subdomain : siteId,
              metadata: { siteId }
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const { input, auth } = ctx;
        const { siteId } = parseWithServiceError(
          targetSchema,
          input.webhookTargetPayload,
          'The CATS webhook target is invalid.'
        );
        const baseUrl = parseWithServiceError(
          secureUrl,
          input.webhookUrl,
          'CATS requires an HTTPS callback URL.'
        );
        const client = new Client({ token: auth.token });
        if (
          input.webhookTargetIdentifier !== siteTarget(siteId) ||
          requiredId((await client.getSite())?.id, 'site') !== siteId
        )
          throw createApiServiceError('The CATS connection does not match the selected site.');
        // CATS exposes no description or client ID. The exact unique URL plus
        // event type identifies a hook even if its POST Location was lost.
        const registrationMarker = randomUUID();
        const receiver = new URL(baseUrl);
        if (receiver.searchParams.has('cats_registration')) {
          throw createApiServiceError(
            'The CATS callback URL already contains a registration marker.'
          );
        }
        receiver.search += `${receiver.search ? '&' : '?'}cats_registration=${registrationMarker}`;
        const url = receiver.toString();
        const secret = randomBytes(32).toString('hex');
        const hooks: Hook[] = [];
        try {
          // One event per POST: the documented Location names one hook and
          // each hook read/delete operation manages that single event.
          for (const event of eventTypes) {
            let id: string;
            try {
              id = await client.createWebhook(event, url, secret);
            } catch (error) {
              const status = getUpstreamErrorStatus(error);
              if (status && status < 500 && status !== 408) throw error;
              let recovered: number | undefined;
              try {
                const matches = [...(await listAllHooks(client)).values()].filter(
                  hook => hook.target_url === url && hook.event === event
                );
                if (matches.length === 1) recovered = matches[0]?.id;
              } catch {
                // Incomplete or unauthorized visibility cannot prove ownership.
              }
              if (!recovered) {
                ctx.warn({
                  reason: 'cats_webhook_create_unconfirmed',
                  message: `Could not reconcile CATS ${event} webhook creation (${registrationMarker}).`
                });
                throw error;
              }
              id = String(recovered);
            }
            if (hooks.some(hook => hook.id === id)) {
              throw createApiServiceError('CATS returned a duplicate webhook ID.');
            }
            hooks.push({ id, event });
            const remote = parseWithServiceError(
              upstreamHookSchema,
              await client.getWebhook(id),
              'CATS returned an invalid created webhook.'
            );
            if (
              String(remote.id) !== id ||
              remote.target_url !== url ||
              remote.event !== event
            ) {
              throw createApiServiceError('CATS did not create the requested webhook.');
            }
          }
        } catch (error) {
          for (const { id } of hooks.reverse()) {
            try {
              await client.deleteWebhook(id);
            } catch {
              ctx.warn({
                reason: 'cats_webhook_rollback_failed',
                message: `Could not remove CATS webhook ${id}.`
              });
            }
          }
          throw error;
        }
        return {
          webhookRegistrationIdentifier: `${siteTarget(siteId)}:${hooks[0]?.id}`,
          webhookRegistrationPayload: { siteId, secret, url, hooks }
        };
      },
      webhookUnregister: async ({ input, auth }) => {
        const saved = parseWithServiceError(
          savedSchema,
          input.webhookRegistrationPayload,
          'The saved CATS webhook registration is invalid.'
        );
        const client = new Client({ token: auth.token });
        if (requiredId((await client.getSite())?.id, 'site') !== saved.siteId) {
          throw createApiServiceError(
            'The CATS connection does not match the registered site.'
          );
        }
        let failure: unknown;
        const notFound = new Map<string, unknown>();
        for (const hook of saved.hooks) {
          try {
            await pruneHook(client, hook, saved.url);
          } catch (error) {
            if (getUpstreamErrorStatus(error) === 404) notFound.set(hook.id, error);
            else failure ??= error;
          }
        }
        if (notFound.size) {
          try {
            const listed = await listAllHooks(client);
            for (const id of listed.keys()) {
              if (notFound.has(String(id))) failure ??= notFound.get(String(id));
            }
          } catch (error) {
            failure ??= error;
          }
        }
        if (failure) throw failure;
      }
    },
    process: async ({ input }) => {
      const registration = savedSchema.safeParse(input.webhookRegistrationPayload);
      if (!registration.success) return reject('invalid_registration', 500);
      const request = input.request;
      if (request.method !== 'POST') return reject('method_not_allowed', 405);
      const requestId = request.headers.get('X-Request-Id');
      const signature = request.headers.get('X-Signature');
      if (
        !requestId ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(requestId) ||
        !signature ||
        !/^HMAC-SHA256 [a-f0-9]{64}$/.test(signature)
      ) {
        return reject('invalid_signature_headers', 401);
      }
      const body = Buffer.from(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: registration.data.secret,
          payload: Buffer.concat([body, Buffer.from(requestId)]),
          digest: 'hex',
          prefix: 'HMAC-SHA256 ',
          signature
        })
      )
        return reject('invalid_signature', 401);
      let raw: unknown;
      try {
        raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
      } catch {
        return reject('invalid_body', 400);
      }
      const delivery = deliverySchema.safeParse(raw);
      if (!delivery.success) return reject('invalid_envelope', 400);
      const { event, previous_status_id, new_status_id, _links, _embedded } = delivery.data;
      if (!eventTypes.has(event)) return reject('unsupported_event', 200);
      // CATS does not put a hook/site ID in its envelope. The registration's
      // secret and subscribed event type bind the delivery to this site.
      if (!registration.data.hooks.some(hook => hook.event === event))
        return reject('registration_mismatch', 403);
      const resource = event.split('.')[0];
      const recordId = recordIdSchema.safeParse(delivery.data[`${resource}_id`]);
      if (!recordId.success || (event.endsWith('.status_changed') && !new_status_id)) {
        return reject('invalid_event', 400);
      }
      return {
        events: [
          {
            payload: {
              event,
              recordId: recordId.data,
              previousStatusId: previous_status_id ?? null,
              newStatusId: new_status_id ?? null,
              links: _links,
              embedded: _embedded,
              requestId
            },
            matchers: [],
            idempotencyKey: `${event}:${requestId}`
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  // Automatic delivery is routed through the saved target subscription.
  .routingMatchers(async () => [])
  .build();

export let recordTriggers = Object.keys(families).map(family => {
  const name = family[0]?.toUpperCase() + family.slice(1);
  return SlateTrigger.create(spec, {
    key: `${family}_changed`,
    name: `${name} Changed`,
    description: `Triggers when a CATS ${family} record changes.`
  })
    .triggerGroup(recordEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['event', 'recordId', 'newStatusId'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.event.startsWith(`${family}.`);
    })
    .map(async ({ input: { requestId, ...output } }) => ({
      type: output.event,
      id: `${output.event}:${requestId}`,
      output
    }))
    .build();
});
