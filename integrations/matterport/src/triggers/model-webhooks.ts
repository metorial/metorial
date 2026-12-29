import { randomBytes } from 'node:crypto';
import { isServiceError } from '@lowerdeck/error';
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
import { Client } from '../lib/client';
import { spec } from '../spec';

const id = z.string().min(1).max(256);
const target = z.object({ rootFolderId: id });
type WebhookTarget = z.infer<typeof target>;
const callbackUser = 'callback';
const hex = (length: number) => z.string().regex(new RegExp(`^[a-f0-9]{${length}}$`));
const keyValue = z.object({ key: z.string(), value: z.string() });
const callback = z.object({
  scheme: z.literal('https'),
  host: z.string().min(1),
  port: z.number().int().min(1).max(65535).nullish(),
  path: z.string().nullish(),
  queryParams: z.array(keyValue).nullish()
});
const saved = target.extend({
  hookId: id,
  customKey: hex(32),
  callback,
  secret: hex(64)
});
const hookIdentity = z.object({ id, customKey: z.string().nullish() });
const hook = hookIdentity.extend({
  version: z.literal(2),
  eventTypes: z.array(z.string()),
  callback: callback.extend({ credType: z.literal('basic') })
});
const callbackList = z.object({
  results: z.array(hookIdentity),
  nextOffset: z.string().nullish()
});
const envelope = z.object({
  modelId: id,
  version: z.union([z.number().int().nonnegative(), z.string().regex(/^\d+$/)]),
  webhookId: id,
  webhookCustomKey: hex(32),
  timestamp: z.iso.datetime({ offset: true }),
  type: z.string(),
  body: z.record(z.string(), z.unknown())
});
const changes = <T extends z.ZodType>(fields: T) =>
  z.object({ previous: fields, current: fields }).passthrough();
const modelOrigin = z
  .object({ type: z.enum(['copy', 'demo', 'transfer', 'processing', 'unknown']) })
  .passthrough();
// The webhook overview lists fewer values than the ModelActivationState and
// ModelAccessVisibility enums of the Model API reference (`flagged`, `password`).
const types = {
  activation_state_changed: changes(
    z
      .object({ state: z.enum(['pending', 'active', 'inactive', 'archived', 'flagged']) })
      .passthrough()
  ),
  bundle_updated: z
    .object({ status: z.enum(['requested', 'delivered', 'canceled', 'failed']), bundleId: id })
    .passthrough(),
  created: modelOrigin,
  deleted: z.object({}).passthrough(),
  details_changed: changes(z.record(z.string(), z.unknown())),
  processed: z
    .object({ status: z.enum(['succeeded', 'failed']), error: z.string().nullish() })
    .passthrough(),
  restored: modelOrigin,
  transferred_in: z.object({ source: id }).passthrough(),
  transferred_out: z.object({ destination: id }).passthrough(),
  visibility_changed: changes(
    z
      .object({
        accessVisibility: z.enum(['private', 'public', 'unlisted', 'active', 'password'])
      })
      .passthrough()
  )
};
const eventTypes = Object.keys(types) as (keyof typeof types)[];
const rootFolder = z.object({ rootFolder: z.object({ id }) });
const targetIdentifier = (scope: WebhookTarget) => `root-folder:${scope.rootFolderId}`;
const resolveTarget = async (client: Client) => ({
  rootFolderId: parseWithServiceError(
    rootFolder,
    await client.graphql('query ModelWebhookAccount { rootFolder { id } }'),
    'Matterport did not return the organization root folder.'
  ).rootFolder.id
});
const getCallbacks = async (client: Client, pageSize: number, offset?: string) =>
  parseWithServiceError(
    z.object({ modelEventWebhookCallbacks: callbackList }),
    await client.graphql(
      'query ModelWebhookCallbacks($pageSize: Int, $offset: String) { modelEventWebhookCallbacks(pageSize: $pageSize, offset: $offset) { nextOffset results { id customKey } } }',
      { pageSize, offset }
    ),
    'Matterport returned invalid webhook registrations.'
  ).modelEventWebhookCallbacks;
const removeHook = async (client: Client, hookId: string) =>
  parseWithServiceError(
    z.object({ removeModelEventWebhookCallback: z.boolean() }),
    await client.graphql(
      'mutation RemoveModelWebhook($id: ID!) { removeModelEventWebhookCallback(id: $id) }',
      { id: hookId }
    ),
    'Matterport returned an invalid webhook removal result.'
  ).removeModelEventWebhookCallback;
const findHook = async (client: Client, hookId: string) => {
  let offset: string | undefined;
  const seen = new Set<string>();
  for (let count = 0; count < 10; count++) {
    const page = await getCallbacks(client, 1000, offset);
    const match = page.results.find(row => row.id === hookId);
    if (match || !page.nextOffset) return match;
    if (seen.has(page.nextOffset)) break;
    offset = page.nextOffset;
    seen.add(offset);
  }
  throw createApiServiceError(
    'Matterport did not return a complete webhook registration list.'
  );
};
// Model API application failures can arrive under HTTP 200 alongside extensions.code.
const graphErrorCode = (error: unknown) => {
  const status = getUpstreamErrorStatus(error);
  return isServiceError(error) && (status === undefined || status <= 400)
    ? error.data.upstreamCode
    : undefined;
};
const verifyRemoval = async (client: Client, hookId: string) => {
  try {
    if (await removeHook(client, hookId)) return;
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404 && graphErrorCode(error) !== 'not.found')
      throw error;
  }
  if (await findHook(client, hookId))
    throw createApiServiceError('Matterport did not confirm webhook removal.');
};
const parseUrl = (value: string): z.infer<typeof callback> => {
  const remote = new URL(
    parseWithServiceError(
      z.url({ protocol: /^https$/ }).refine(value => {
        const url = new URL(value);
        return !url.username && !url.password && !url.hash;
      }),
      value,
      'Matterport webhook URLs must use HTTPS and cannot include credentials or a fragment.'
    )
  );
  return {
    scheme: 'https',
    host: remote.hostname,
    port: Number(remote.port || 443),
    path: remote.pathname.slice(1),
    queryParams: [...remote.searchParams].map(([key, value]) => ({ key, value }))
  };
};
const callbackKey = (value: z.infer<typeof callback>) =>
  JSON.stringify([
    value.scheme,
    value.host.toLowerCase(),
    value.port ?? 443,
    (value.path ?? '').replace(/^\//, ''),
    value.queryParams?.map(item => [item.key, item.value]) ?? []
  ]);
const eventId = (event: z.infer<typeof envelope>) =>
  `${event.modelId}:${event.version}:${event.type}:${new Date(event.timestamp).toISOString()}`;

export const modelWebhooks = triggerGroup(spec, {
  key: 'model_webhooks',
  name: 'Enterprise Model Events',
  description:
    'Receive Matterport model lifecycle, processing and change events through Enterprise webhooks.',
  eventSchema: envelope
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken != null)
          throw createApiServiceError(
            'Matterport webhook targets do not support page tokens.'
          );
        if (ctx.auth?.authType !== 'basic') return { targets: [], nextPageToken: null };
        const client = new Client(ctx.auth);
        try {
          const target = await resolveTarget(client);
          await getCallbacks(client, 1);
          return {
            targets: [
              {
                webhookTargetIdentifier: targetIdentifier(target),
                webhookTargetPayload: target,
                targetOwnership: 'multi_user' as const,
                name: 'Matterport organization model events',
                metadata: {}
              }
            ],
            nextPageToken: null
          };
        } catch (error) {
          const status = getUpstreamErrorStatus(error);
          const code = graphErrorCode(error);
          if (
            status === 403 ||
            status === 404 ||
            code === 'request.unauthorized' ||
            code === 'not.found'
          )
            return { targets: [], nextPageToken: null };
          throw error;
        }
      },
      webhookRegister: async ctx => {
        if (ctx.auth?.authType !== 'basic')
          throw createApiServiceError(
            'Connect an Enterprise Matterport Developer API token to register webhooks.'
          );
        const client = new Client(ctx.auth);
        const expected = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Matterport webhook target.'
        );
        const current = await resolveTarget(client);
        if (
          current.rootFolderId !== expected.rootFolderId ||
          targetIdentifier(current) !== ctx.input.webhookTargetIdentifier
        )
          throw createApiServiceError(
            'The current Matterport organization does not match the webhook target.'
          );
        const callback = parseUrl(ctx.input.webhookUrl);
        const customKey = randomBytes(16).toString('hex');
        const secret = randomBytes(32).toString('hex');
        const response = await client.graphql<{ addModelEventWebhookCallback: unknown }>(
          'mutation AddModelWebhook($input: ModelEventCallbackInput!) { addModelEventWebhookCallback(input: $input) { id customKey version eventTypes callback { scheme host port path queryParams { key value } credType } } }',
          {
            input: {
              callback: {
                ...callback,
                credType: 'basic',
                credKey: callbackUser,
                credSecret: secret
              },
              customKey,
              eventTypes,
              version: 2
            }
          },
          [secret]
        );
        const hookId = parseWithServiceError(
          z.object({ id }),
          response.addModelEventWebhookCallback,
          'Matterport did not return a webhook registration ID.'
        ).id;
        try {
          const registered = parseWithServiceError(
            hook,
            response.addModelEventWebhookCallback,
            'Matterport returned invalid webhook registration settings.'
          );
          if (
            registered.customKey !== customKey ||
            callbackKey(registered.callback) !== callbackKey(callback) ||
            registered.eventTypes.length !== eventTypes.length ||
            !eventTypes.every(type => registered.eventTypes.includes(type))
          )
            throw createApiServiceError(
              'Matterport returned unexpected webhook registration settings.'
            );
          return {
            webhookRegistrationIdentifier: hookId,
            webhookRegistrationPayload: { ...current, hookId, customKey, callback, secret }
          };
        } catch (error) {
          await verifyRemoval(client, hookId);
          throw error;
        }
      },
      webhookUnregister: async ctx => {
        const registration = parseWithServiceError(
          saved,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Matterport webhook registration.'
        );
        if (ctx.auth?.authType !== 'basic')
          throw createApiServiceError(
            'Connect an Enterprise Matterport Developer API token to remove webhooks.'
          );
        const client = new Client(ctx.auth);
        if ((await resolveTarget(client)).rootFolderId !== registration.rootFolderId)
          throw createApiServiceError(
            'The current Matterport organization does not match the saved registration.'
          );
        const existing = await findHook(client, registration.hookId);
        if (!existing) return;
        if (existing.customKey !== registration.customKey)
          throw createApiServiceError(
            'The Matterport callback no longer matches the saved registration.'
          );
        await verifyRemoval(client, registration.hookId);
      }
    },
    process: async ctx => {
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn(`matterport_webhook_${reason}`);
        return skipWebhook(`matterport_webhook_${reason}`, { status, headers, body: '' });
      };
      const registration = saved.safeParse(ctx.input.webhookRegistrationPayload);
      if (!registration.success) return skip('registration_invalid', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      // Matterport v2 sends per-endpoint Basic credentials, but does not sign the body.
      const received = request.headers
        .get('authorization')
        ?.match(/^Basic ([A-Za-z0-9+/]+={0,2})$/i)?.[1];
      const credential = Buffer.from(`${callbackUser}:${registration.data.secret}`).toString(
        'base64'
      );
      if (!timingSafeStringEqual(credential, received)) return skip('credential_invalid', 401);
      let json: unknown;
      try {
        json = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return skip('json_invalid', 400);
      }
      const identity = z
        .object({ webhookId: id, webhookCustomKey: hex(32), type: z.string() })
        .safeParse(json);
      if (!identity.success) return skip('envelope_invalid', 400);
      if (
        identity.data.webhookId !== registration.data.hookId ||
        identity.data.webhookCustomKey !== registration.data.customKey
      )
        return skip('identity_mismatch', 403);
      const type = eventTypes.find(type => type === identity.data.type);
      if (!type) return skip('event_unsupported', 200);
      const event = envelope.safeParse(json);
      if (!event.success) return skip('envelope_invalid', 400);
      const age = Date.now() - Date.parse(event.data.timestamp);
      if (age < -300_000 || age >= 86_400_000) return skip('timestamp_outside_window', 401);
      if (!types[type].safeParse(event.data.body).success) return skip('event_invalid', 400);
      return {
        events: [{ payload: event.data, matchers: [], idempotencyKey: eventId(event.data) }],
        response: { status: 200, body: '' }
      };
    }
  })
  // Automatic webhook targets route using the authenticated organization registration.
  .routingMatchers(async () => [])
  .build();

const labels = {
  activation_state_changed: 'Model Activation State Changed',
  bundle_updated: 'Model Bundle Updated',
  created: 'Model Uploaded or Created',
  deleted: 'Model Deleted',
  details_changed: 'Model Details Changed',
  processed: 'Model Processing Finished',
  restored: 'Model Restored',
  transferred_in: 'Model Transferred In',
  transferred_out: 'Model Transferred Out',
  visibility_changed: 'Model Visibility Changed'
};
export const modelWebhookTriggers = eventTypes.map(type => {
  const bodySchema = types[type];
  const input = envelope.extend({ type: z.literal(type), body: bodySchema });
  const output = z.object({
    modelId: id,
    version: z.string(),
    occurredAt: envelope.shape.timestamp,
    change: bodySchema
  });
  return SlateTrigger.create(spec, { key: `webhook_model_${type}`, name: labels[type] })
    .authMethods(['api_token'])
    .triggerGroup(modelWebhooks)
    .input(input)
    .output(output)
    .eventAttributes(['modelId'])
    .matches(payload => input.safeParse(payload).success)
    .map(async ({ input }) => ({
      type: `model.${type}`,
      id: eventId(input),
      output: {
        modelId: input.modelId,
        version: String(input.version),
        occurredAt: input.timestamp,
        change: input.body
      }
    }))
    .build();
});
