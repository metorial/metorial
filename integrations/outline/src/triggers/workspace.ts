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
import { Client, clientConfig } from '../lib/client';
import { paginationSchema } from '../lib/schemas';
import { requireValue } from '../lib/validation';
import { spec } from '../spec';

const uuid = z.uuid();
const date = z.iso.datetime({ offset: true });
const target = z.object({ baseUrl: z.string().url(), workspaceId: uuid });
const signingSecret = z.string().regex(/^[a-f0-9]{64}$/);
const registration = target.extend({
  hookId: uuid,
  secret: signingSecret
});
const receipt = z.object({
  id: uuid,
  url: z.string(),
  events: z.array(z.string()),
  enabled: z.boolean(),
  secret: z.string()
});
const listedHook = receipt.extend({ secret: z.string().nullish() });
const listedHookIdentity = z.looseObject({ id: uuid, name: z.string(), url: z.string() });
const hookNamePrefix = 'Workspace change notifications (';
const hookNameId = z.uuidv4();
const hasOwnershipMarker = (name: string) =>
  name.startsWith(hookNamePrefix) &&
  name.endsWith(')') &&
  hookNameId.safeParse(name.slice(hookNamePrefix.length, -1)).success;
const envelope = z.object({
  id: uuid,
  actorId: uuid,
  webhookSubscriptionId: uuid,
  createdAt: date,
  event: z.string().min(1),
  payload: z.object({ id: uuid, model: z.record(z.string(), z.unknown()).nullable() })
});
const output = z.object({
  deliveryId: uuid,
  workspaceId: uuid,
  actorId: uuid,
  resourceId: uuid,
  deliveredAt: date,
  model: z.record(z.string(), z.unknown()).nullable()
});
const eventSchema = output.extend({ event: z.string() });
const httpsUrl = z.url({ protocol: /^https$/ }).refine(value => {
  const parsed = new URL(value);
  return !parsed.username && !parsed.password && !parsed.hash;
});
const families = {
  document_events: {
    name: 'Document Events',
    events: ['documents.publish', 'documents.update', 'documents.archive', 'documents.delete']
  },
  collection_events: {
    name: 'Collection Events',
    events: ['collections.create', 'collections.update', 'collections.delete']
  },
  comment_events: {
    name: 'Comment Events',
    events: ['comments.create', 'comments.update', 'comments.delete']
  }
};
const subscribedEvents = Object.values(families).flatMap(family => family.events);
const targetId = (value: z.infer<typeof target>) =>
  JSON.stringify([value.baseUrl, value.workspaceId]);
const targetFor = (client: Client, workspaceId: string) =>
  parseWithServiceError(
    target,
    { baseUrl: client.baseUrl, workspaceId },
    'Outline returned an invalid workspace identity.'
  );
const permissionDenied = (error: unknown) =>
  [403, 404].includes(getUpstreamErrorStatus(error) ?? 0);

async function assertWorkspace(client: Client, saved: z.infer<typeof target>) {
  requireValue(client.baseUrl === saved.baseUrl, 'The Outline instance changed.');
  const { team, user } = await client.getIdentity();
  requireValue(
    team.id === saved.workspaceId && user.role === 'admin' && !user.isSuspended,
    'Use an active Outline administrator token for this workspace.'
  );
}

async function listWorkspaceHooks(client: Client) {
  // Outline currently caps each workspace at ten subscriptions. Its list can
  // include nextPath even on the last page; check the actual workspace count.
  const listed = await client.post('webhookSubscriptions.list', { limit: 25, offset: 0 });
  const page = paginationSchema.safeParse(listed.pagination);
  const hooks = z.array(z.looseObject({ id: uuid })).safeParse(listed.data);
  if (
    !page.success ||
    !hooks.success ||
    page.data.offset !== 0 ||
    page.data.total !== hooks.data.length ||
    new Set(hooks.data.map(hook => hook.id)).size !== hooks.data.length
  )
    return undefined;
  return hooks.data;
}

async function removeHook(client: Client, id: string) {
  try {
    await client.accepted('webhookSubscriptions.delete', { id });
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;
    const hooks = await listWorkspaceHooks(client);
    if (!hooks || hooks.some(hook => hook.id === id)) throw error;
  }
}

const hasRequestedEvents = (events: string[]) =>
  events.length === subscribedEvents.length &&
  subscribedEvents.every(event => events.includes(event));

async function findExistingHook(client: Client, url: string) {
  const hooks = parseWithServiceError(
    z.array(listedHookIdentity),
    await listWorkspaceHooks(client),
    'Outline did not return a complete webhook list. Cannot safely register a webhook.'
  );
  const matches = hooks.filter(hook => hook.url === url && hasOwnershipMarker(hook.name));
  if (!matches.length) return undefined;
  requireValue(
    matches.length === 1,
    'Multiple Outline webhooks match this registration. Resolve them in Settings → Webhooks before retrying.'
  );
  const hook = listedHook.safeParse(matches[0]).data;
  const secret = signingSecret.safeParse(hook?.secret);
  requireValue(
    hook?.enabled && hasRequestedEvents(hook.events) && secret.success,
    'A matching Outline webhook exists, but its configuration or signing secret could not be verified. Check the webhook and token permissions before retrying.'
  );
  return { id: hook.id, secret: secret.data };
}

async function recoverHook(
  client: Client,
  request: { name: string; url: string; secret: string }
) {
  const hooks = await listWorkspaceHooks(client);
  const matches = hooks?.filter(
    hook => hook.name === request.name && hook.url === request.url
  );
  if (matches?.length !== 1) return undefined;
  const hook = listedHook.safeParse(matches[0]).data;
  // List omits secrets unless the credential can update webhooks. The random,
  // non-secret attempt name and exact URL identify this create in either case.
  if (!hook || (hook.secret !== undefined && hook.secret !== request.secret)) return undefined;
  if (hook.enabled && hasRequestedEvents(hook.events)) return hook.id;
  await removeHook(client, hook.id);
  return undefined;
}

export const workspaceEvents = triggerGroup(spec, {
  key: 'workspace',
  name: 'Workspace Events',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        requireValue(
          ctx.input.pageToken === null,
          'Outline has one workspace per connection.'
        );
        const client = new Client(clientConfig(ctx.auth, ctx.config));
        try {
          const { user, team } = await client.getIdentity();
          if (user.role !== 'admin' || user.isSuspended)
            return { targets: [], nextPageToken: null };
          await client.post('webhookSubscriptions.list', { limit: 1 });
          const scope = targetFor(client, team.id);
          return {
            targets: [
              {
                webhookTargetIdentifier: targetId(scope),
                webhookTargetPayload: scope,
                name: team.name,
                metadata: { workspaceId: scope.workspaceId },
                targetOwnership: 'multi_user'
              }
            ],
            nextPageToken: null
          };
        } catch (error) {
          if (permissionDenied(error)) return { targets: [], nextPageToken: null };
          throw error;
        }
      },
      webhookRegister: async ctx => {
        const scope = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Outline workspace target.'
        );
        requireValue(
          ctx.input.webhookTargetIdentifier === targetId(scope),
          'The Outline workspace target changed.'
        );
        const url = httpsUrl.safeParse(ctx.input.webhookUrl);
        requireValue(url.success, 'Outline requires an HTTPS webhook URL.');
        const client = new Client(clientConfig(ctx.auth, ctx.config));
        await assertWorkspace(client, scope);
        const registered = (hookId: string, secret: string) => ({
          webhookRegistrationIdentifier: hookId,
          webhookRegistrationPayload: { ...scope, hookId, secret }
        });
        // A failed attempt can commit after its readback. The next operation
        // has neither the previous attempt ID nor its secret; check the current
        // workspace for the exact URL and ownership marker before any create.
        const existing = await findExistingHook(client, url.data);
        if (existing) return registered(existing.id, existing.secret);
        const secret = randomBytes(32).toString('hex');
        const request = {
          name: `${hookNamePrefix}${randomUUID()})`,
          url: url.data,
          secret,
          events: subscribedEvents
        };
        const reconcile = async (originalError: unknown) => {
          try {
            const hookId = await recoverHook(client, request);
            if (hookId) return registered(hookId, secret);
          } catch {
            // Readback failure does not replace the original create failure.
          }
          throw originalError;
        };
        let response: Awaited<ReturnType<Client['post']>>;
        try {
          response = await client.post('webhookSubscriptions.create', request);
        } catch (error) {
          const status = getUpstreamErrorStatus(error);
          if (status === undefined || status === 408 || status >= 500) return reconcile(error);
          throw error;
        }
        const hook = receipt.safeParse(response.data).data;
        if (
          hook?.enabled &&
          hook.url === request.url &&
          hook.secret === secret &&
          hasRequestedEvents(hook.events)
        )
          return registered(hook.id, secret);
        const error = createApiServiceError(
          'Outline did not confirm the requested webhook configuration.'
        );
        const created = z.object({ id: uuid }).safeParse(response.data);
        if (!created.success) return reconcile(error);
        await removeHook(client, created.data.id);
        throw error;
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Outline webhook registration.'
        );
        const client = new Client(clientConfig(ctx.auth, ctx.config));
        await assertWorkspace(client, saved);
        await removeHook(client, saved.hookId);
      }
    },
    process: async ctx => {
      const { request } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `outline_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_not_allowed', 405, { Allow: 'POST' });
      const header = /^t=(\d{13}),s=([a-f0-9]{64})$/.exec(
        request.headers.get('outline-signature') ?? ''
      );
      if (!header) return skip('signature_invalid', 401);
      // Outline signs each attempt with its current millisecond timestamp.
      if (Math.abs(Date.now() - Number(header[1])) > 300_000)
        return skip('timestamp_outside_window', 401);
      let raw: Buffer;
      try {
        raw = Buffer.from(await request.arrayBuffer());
      } catch {
        return skip('body_invalid', 400);
      }
      if (
        !verifyHmacSignature({
          secret: saved.data.secret,
          payload: Buffer.concat([Buffer.from(`${header[1]}.`), raw]),
          signature: header[2]!,
          digest: 'hex'
        })
      )
        return skip('signature_invalid', 401);
      let value: unknown;
      try {
        value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('body_invalid', 400);
      }
      const parsed = envelope.safeParse(value);
      if (!parsed.success) return skip('envelope_invalid', 400);
      const event = parsed.data;
      if (event.webhookSubscriptionId !== saved.data.hookId)
        return skip('subscription_mismatch', 403);
      if (!subscribedEvents.includes(event.event)) return skip('event_unsupported', 200);
      return {
        events: [
          {
            payload: {
              event: event.event,
              deliveryId: event.id,
              workspaceId: saved.data.workspaceId,
              actorId: event.actorId,
              resourceId: event.payload.id,
              deliveredAt: event.createdAt,
              model: event.payload.model
            },
            idempotencyKey: event.id,
            matchers: [] // Automatic routing uses the verified workspace subscription.
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => []) // Automatic routing uses target subscriptions.
  .build();

export const outlineTriggers = Object.entries(families).map(([key, { name, events }]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(workspaceEvents)
    .input(eventSchema)
    .output(output)
    .eventAttributes(['workspaceId', 'resourceId', 'actorId'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && events.includes(parsed.data.event);
    })
    .map(async ({ input: { event, ...output } }) => ({
      type: event,
      id: output.deliveryId,
      output
    }))
    .build()
);
