import { createHash, randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  timingSafeStringEqual
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { eventFamilies } from './events';

export let secretHeader = 'x-datocms-webhook-secret';
let secretSchema = z.string().regex(/^[a-f0-9]{64}$/);
let hookIdSchema = z.string().regex(/^[a-zA-Z0-9_-]+$/);
let targetSchema = z.object({
  siteId: z.string().min(1),
  environment: z.string().min(1).nullable()
});
export let registrationSchema = targetSchema.extend({
  hookId: hookIdSchema,
  secret: secretSchema
});

type Target = z.infer<typeof targetSchema>;
let targetId = (target: Target) => JSON.stringify([target.siteId, target.environment]);
let targetFor = async (token: string, environment: string | null) => {
  let project = await new Client({ token, environment: environment ?? undefined }).getSite();
  return parseWithServiceError(
    targetSchema.extend({ name: z.string().min(1) }),
    { siteId: project?.id, name: project?.name, environment },
    'DatoCMS did not return a valid project identity for this connection.'
  );
};

let hookIdentitySchema = z.object({
  type: z.literal('webhook'),
  id: hookIdSchema,
  name: z.string().min(1),
  url: z.string().min(1),
  headers: z.record(z.string(), z.string()).nullable()
});
let filtersSchema = z.array(
  z.object({ entity_type: z.string(), entity_ids: z.array(z.string()) })
);
let hookSchema = hookIdentitySchema.extend({
  enabled: z.literal(true),
  auto_retry: z.literal(true),
  payload_api_version: z.literal('3'),
  nested_items_in_payload: z.literal(false),
  custom_payload: z.null(),
  http_basic_user: z.null(),
  http_basic_password: z.null(),
  events: z.array(
    z.object({
      entity_type: z.string(),
      event_types: z.array(z.string()),
      filters: filtersSchema
    })
  )
});

let getHooks = async (client: Client) =>
  parseWithServiceError(
    z.array(hookIdentitySchema),
    await client.listWebhooks(),
    'DatoCMS returned an invalid webhook list.'
  );

let removeHook = async (client: Client, hookId: string) => {
  try {
    await client.deleteWebhook(hookId);
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;
    // CMA lists all project webhooks. A denied or malformed list cannot prove absence.
    let hooks = await getHooks(client);
    if (hooks.some(hook => hook.id === hookId || hook.headers === null)) throw error;
  }
};

export let listTargets = async (
  token: string,
  environment: string | undefined,
  pageToken: unknown
) => {
  if (pageToken !== null)
    throw createApiServiceError('Invalid DatoCMS webhook target page token.');
  try {
    let { name, ...target } = await targetFor(token, environment || null);
    let hooks = await getHooks(new Client({ token }));
    if (hooks.some(hook => hook.headers === null)) return { targets: [], nextPageToken: null };
    return {
      targets: [
        {
          webhookTargetIdentifier: targetId(target),
          name: `${name} · ${target.environment ?? 'Primary environment'}`,
          metadata: target,
          webhookTargetPayload: target,
          targetOwnership: 'single_user' as const
        }
      ],
      nextPageToken: null
    };
  } catch (error) {
    let status = getUpstreamErrorStatus(error);
    if (status === 403 || status === 404) return { targets: [], nextPageToken: null };
    throw error;
  }
};

export let register = async (
  token: string,
  environment: string | undefined,
  input: {
    webhookTargetIdentifier: string;
    webhookTargetPayload: unknown;
    webhookUrl: string;
  },
  warn: (reason: string) => void
) => {
  let requested = parseWithServiceError(
    targetSchema,
    input.webhookTargetPayload,
    'Invalid DatoCMS webhook target.'
  );
  let { siteId, environment: resolvedEnvironment } = await targetFor(
    token,
    environment || null
  );
  let target = { siteId, environment: resolvedEnvironment };
  if (
    targetId(target) !== input.webhookTargetIdentifier ||
    targetId(requested) !== targetId(target)
  ) {
    throw createApiServiceError(
      'The DatoCMS webhook target no longer matches this project and environment.'
    );
  }
  let url = parseWithServiceError(
    z.url({ protocol: /^https$/ }).refine(value => {
      let parsed = new URL(value);
      return !parsed.username && !parsed.password && !parsed.hash && !/[{}]/.test(value);
    }),
    input.webhookUrl,
    'DatoCMS webhooks require an HTTPS URL without user information, a fragment, or template variables.'
  );
  let client = new Client({ token });
  let name = `Content events ${createHash('sha256')
    .update(JSON.stringify([url, targetId(target)]))
    .digest('hex')
    .slice(0, 24)}`;
  let secret = randomBytes(32).toString('hex');
  let filter =
    target.environment === null
      ? { entity_type: 'environment_type', entity_ids: ['primary'] }
      : { entity_type: 'environment', entity_ids: [target.environment] };
  let events = eventFamilies.map(({ entity, actions }) => ({
    entity_type: entity,
    event_types: actions.map(([action]) => action),
    filters: [filter]
  }));
  let settings = {
    name,
    url,
    headers: { [secretHeader]: secret },
    events,
    custom_payload: null,
    http_basic_user: null,
    http_basic_password: null,
    enabled: true,
    payload_api_version: '3',
    nested_items_in_payload: false,
    auto_retry: true
  };
  let invalidHook = () =>
    createApiServiceError(
      'DatoCMS did not return the expected webhook configuration. Use a Content Management API token with permission to manage webhooks.',
      { reason: 'datocms_webhook_configuration_mismatch' }
    );
  let matchesOwner = (hook: z.infer<typeof hookIdentitySchema>, hookId: string) =>
    hook.id === hookId && hook.name === name && hook.url === url;
  let hasCreatedSecret = (hook: z.infer<typeof hookIdentitySchema>) =>
    Object.entries(hook.headers ?? {}).some(
      ([key, value]) =>
        key.toLowerCase() === secretHeader && timingSafeStringEqual(secret, value)
    );
  let confirmed = (raw: unknown, hookId: string, expectedSecret?: string) => {
    let hook = hookSchema.safeParse(raw);
    if (!hook.success || !matchesOwner(hook.data, hookId)) {
      throw invalidHook();
    }
    let headers = Object.entries(hook.data.headers ?? {});
    let [header] = headers;
    let received = secretSchema.safeParse(header?.[1]);
    if (
      headers.length !== 1 ||
      header?.[0].toLowerCase() !== secretHeader ||
      !received.success ||
      (expectedSecret !== undefined && !timingSafeStringEqual(expectedSecret, received.data))
    ) {
      throw invalidHook();
    }
    let actual = hook.data.events;
    if (
      actual.length !== events.length ||
      !events.every(expected => {
        let found = actual.find(event => event.entity_type === expected.entity_type);
        let actualFilter = found?.filters[0];
        return (
          found &&
          found.event_types.length === expected.event_types.length &&
          expected.event_types.every(type => found.event_types.includes(type)) &&
          found.filters.length === 1 &&
          actualFilter?.entity_type === filter.entity_type &&
          actualFilter.entity_ids.length === 1 &&
          actualFilter.entity_ids[0] === filter.entity_ids[0]
        );
      })
    ) {
      throw invalidHook();
    }
    return {
      webhookRegistrationIdentifier: hookId,
      webhookRegistrationPayload: { ...target, hookId, secret: received.data }
    };
  };
  let selectUnique = (hooks: z.infer<typeof hookIdentitySchema>[]) => {
    if (hooks.some(hook => hook.headers === null)) throw invalidHook();
    let matches = hooks.filter(hook => hook.name === name && hook.url === url);
    if (matches.length > 1) throw invalidHook();
    return matches[0];
  };

  let beforeCreate = await getHooks(client);
  let existing = selectUnique(beforeCreate);
  if (existing) return confirmed(await client.getWebhook(existing.id), existing.id);
  let beforeIds = new Set(beforeCreate.map(hook => hook.id));
  let confirmNewId = (hookId: string) => {
    if (beforeIds.has(hookId)) throw invalidHook();
  };
  let readbackOrRollback = async (hookId: string) => {
    confirmNewId(hookId);
    let readback: unknown;
    try {
      readback = await client.getWebhook(hookId);
      return confirmed(readback, hookId, secret);
    } catch (error) {
      // Only remove a hook that reads back with this attempt's random header.
      let owner = hookIdentitySchema.safeParse(readback);
      if (
        !owner.success ||
        !matchesOwner(owner.data, hookId) ||
        !hasCreatedSecret(owner.data)
      ) {
        warn('datocms_webhook_create_cleanup_failed');
      } else {
        try {
          await removeHook(client, hookId);
        } catch {
          warn('datocms_webhook_create_cleanup_failed');
        }
      }
      throw error;
    }
  };
  let recover = async () => {
    let candidate = selectUnique(await getHooks(client));
    return candidate ? readbackOrRollback(candidate.id) : null;
  };
  let created: unknown;
  try {
    created = await client.createWebhookSubscription(settings);
  } catch (error) {
    let status = getUpstreamErrorStatus(error);
    // DatoCMS can return 422 for a duplicate name; only an exact readback recovers it.
    if (status !== undefined && status < 500 && ![408, 409, 422].includes(status)) throw error;
    let recovered = await recover();
    if (recovered) return recovered;
    throw error;
  }
  let identity = z.object({ id: hookIdSchema }).safeParse(created);
  if (!identity.success) {
    let recovered = await recover();
    if (recovered) return recovered;
    throw invalidHook();
  }
  let hookId = identity.data.id;
  confirmNewId(hookId);
  try {
    return confirmed(created, hookId, secret);
  } catch {
    return readbackOrRollback(hookId);
  }
};

export let unregister = async (token: string, saved: unknown) => {
  let registration = parseWithServiceError(
    registrationSchema,
    saved,
    'Invalid DatoCMS webhook registration.'
  );
  // Cleanup is project-wide. The connection's selected environment may have
  // changed or the named sandbox may have been deleted since registration.
  let project = await targetFor(token, null);
  if (project.siteId !== registration.siteId) {
    throw createApiServiceError('The DatoCMS project does not match the saved webhook.');
  }
  await removeHook(new Client({ token }), registration.hookId);
};
