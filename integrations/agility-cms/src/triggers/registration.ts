import { createHash, randomBytes } from 'node:crypto';
import { createApiServiceError, getUpstreamErrorStatus, parseWithServiceError } from 'slates';
import { z } from 'zod';
import { MgmtClient } from '../lib/client';

let targetSchema = z.object({
  region: z.enum(['usa', 'usa2', 'canada', 'europe', 'australia']),
  instanceGuid: z.string().regex(/^[a-z0-9-]+$/i)
});
let hookIdSchema = z.guid();
let signingSecretSchema = z.string().regex(/^whsec_[A-Za-z0-9+/]{43}=$/);
export let registrationSchema = targetSchema.extend({
  hookId: hookIdSchema,
  signingSecret: signingSecretSchema
});

type Target = z.infer<typeof targetSchema>;
type Auth = { region: Target['region']; token: string; authMethod: 'oauth' | 'api_key' };

let hookIdentitySchema = z.object({
  rowKey: hookIdSchema,
  name: z.string().nullish(),
  url: z.string().nullish()
});
let listSchema = z.object({
  items: z.array(hookIdentitySchema),
  token: z.string().nullish()
});
let hookOwnerSchema = hookIdentitySchema.extend({
  instanceGuid: targetSchema.shape.instanceGuid
});
let hookSchema = hookOwnerSchema.extend({
  enabled: z.literal(true),
  secureDeliveryEnabled: z.literal(true),
  contentPublishEvents: z.literal(true),
  contentSaveEvents: z.literal(true),
  contentWorkflowEvents: z.literal(true),
  retriesEnabled: z.literal(true),
  retryCount: z.literal(3),
  retrySpeed: z.literal('fast'),
  signingSecret: signingSecretSchema
});

let invalidHook = () =>
  createApiServiceError(
    'Agility CMS did not return the expected webhook settings and signing secret. Use OAuth with webhook management and Full Control access.',
    { reason: 'agility_cms_webhook_configuration_mismatch' }
  );
let getTarget = (auth: Auth, guid: string) =>
  parseWithServiceError(
    targetSchema,
    { region: auth.region, instanceGuid: guid.trim() },
    'Use a valid Agility CMS instance GUID and region.'
  );
let targetId = (target: Target) =>
  JSON.stringify([target.region, target.instanceGuid.toLowerCase()]);
let clientFor = (auth: Auth, target: Target) =>
  new MgmtClient({
    ...auth,
    guid: target.instanceGuid,
    locale: 'en-us' // Webhook routes are instance-scoped and do not send a locale.
  });
let readPage = async (client: MgmtClient, take: number, token?: string) =>
  parseWithServiceError(
    listSchema,
    await client.listWebhooks(take, token),
    'Agility CMS returned an invalid webhook list.'
  );

// An incomplete list cannot establish absence (or that a callback URL is unique).
let readAllHooks = async (client: MgmtClient) => {
  let hooks: z.infer<typeof hookIdentitySchema>[] = [];
  let seen = new Set<string>();
  let token: string | undefined;
  for (let page = 0; page < 10; page++) {
    let result = await readPage(client, 20, token);
    hooks.push(...result.items);
    if (!result.token) return hooks;
    if (seen.has(result.token)) break;
    seen.add(result.token);
    token = result.token;
  }
  throw createApiServiceError(
    'Agility CMS webhook discovery did not reach the end of the list.',
    {
      reason: 'agility_cms_webhook_list_incomplete'
    }
  );
};

let removeHook = async (client: MgmtClient, hookId: string) => {
  try {
    await client.deleteWebhook(hookId);
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;
    let hooks = await readAllHooks(client);
    if (hooks.some(hook => hook.rowKey.toLowerCase() === hookId.toLowerCase())) throw error;
  }
};

export let listTargets = async (auth: Auth, guid: string, pageToken: unknown) => {
  if (pageToken !== null)
    throw createApiServiceError('Invalid Agility CMS target page token.');
  if (auth.authMethod !== 'oauth') return { targets: [], nextPageToken: null };
  let target = getTarget(auth, guid);
  try {
    await readPage(clientFor(auth, target), 1);
  } catch (error) {
    let status = getUpstreamErrorStatus(error);
    if (status === 403 || status === 404) return { targets: [], nextPageToken: null };
    throw error;
  }
  return {
    targets: [
      {
        webhookTargetIdentifier: targetId(target),
        name: `Agility CMS · ${target.instanceGuid}`,
        metadata: target,
        webhookTargetPayload: target,
        targetOwnership: 'single_user' as const
      }
    ],
    nextPageToken: null
  };
};

export let register = async (
  auth: Auth,
  guid: string,
  input: {
    webhookTargetIdentifier: string;
    webhookTargetPayload: unknown;
    webhookUrl: string;
  },
  warn: (reason: string) => void
) => {
  let target = getTarget(auth, guid);
  let requested = parseWithServiceError(
    targetSchema,
    input.webhookTargetPayload,
    'Invalid Agility CMS webhook target.'
  );
  if (
    targetId(target) !== input.webhookTargetIdentifier ||
    targetId(requested) !== targetId(target)
  ) {
    throw createApiServiceError(
      'The Agility CMS webhook target no longer matches this connection.'
    );
  }
  let url = parseWithServiceError(
    z.url({ protocol: /^https$/ }).refine(value => {
      let parsed = new URL(value);
      return !parsed.username && !parsed.password && !parsed.hash;
    }),
    input.webhookUrl,
    'Agility CMS webhooks require an HTTPS URL without user information or a fragment.'
  );
  let client = clientFor(auth, target);
  let urlHash = createHash('sha256').update(url).digest('hex').slice(0, 24);
  let baseName = `Content events ${urlHash}`;
  let namePrefix = `${baseName}-`;
  // Agility mints the signing secret. Use the supported display name to
  // distinguish this save attempt from another registration for the same URL.
  let name = `${namePrefix}${randomBytes(8).toString('hex')}`;
  let settings = {
    name,
    url,
    instanceGuid: target.instanceGuid,
    enabled: true,
    secureDeliveryEnabled: true,
    contentPublishEvents: true,
    contentSaveEvents: true,
    contentWorkflowEvents: true,
    retriesEnabled: true,
    retryCount: 3,
    retrySpeed: 'fast'
  };
  let matchesOwner = (hook: z.infer<typeof hookOwnerSchema>, hookId: string, name: string) =>
    hook.rowKey.toLowerCase() === hookId.toLowerCase() &&
    hook.name === name &&
    hook.url === url &&
    hook.instanceGuid.toLowerCase() === target.instanceGuid.toLowerCase();
  let confirmed = (raw: unknown, hookId: string, name: string) => {
    let hook = hookSchema.safeParse(raw);
    if (!hook.success || !matchesOwner(hook.data, hookId, name)) {
      throw invalidHook();
    }
    return {
      webhookRegistrationIdentifier: hookId,
      webhookRegistrationPayload: { ...target, hookId, signingSecret: hook.data.signingSecret }
    };
  };
  let selectUnique = (hooks: z.infer<typeof hookIdentitySchema>[]) => {
    let matches = hooks.flatMap(({ rowKey, name, url: hookUrl }) => {
      if (!name || hookUrl !== url) return [];
      let isAttemptName =
        name.startsWith(namePrefix) && /^[a-f0-9]{16}$/.test(name.slice(namePrefix.length));
      return name === baseName || isAttemptName ? [{ rowKey, name }] : [];
    });
    if (matches.length > 1) throw invalidHook();
    return matches[0];
  };

  let beforeCreate = await readAllHooks(client);
  let existing = selectUnique(beforeCreate);
  if (existing) {
    return confirmed(await client.getWebhook(existing.rowKey), existing.rowKey, existing.name);
  }
  let beforeIds = new Set(beforeCreate.map(hook => hook.rowKey.toLowerCase()));
  let confirmNewId = (hookId: string) => {
    if (beforeIds.has(hookId.toLowerCase())) throw invalidHook();
  };
  let readbackOrRollback = async (hookId: string) => {
    confirmNewId(hookId);
    let readback: unknown;
    try {
      readback = await client.getWebhook(hookId);
      return confirmed(readback, hookId, name);
    } catch (error) {
      // The exact in-scope resource must read back with this attempt's identity.
      let owner = hookOwnerSchema.safeParse(readback);
      if (!owner.success || !matchesOwner(owner.data, hookId, name)) {
        warn('agility_cms_webhook_create_cleanup_failed');
      } else {
        try {
          await removeHook(client, hookId);
        } catch {
          warn('agility_cms_webhook_create_cleanup_failed');
        }
      }
      throw error;
    }
  };
  let recover = async () => {
    let candidate = selectUnique(await readAllHooks(client));
    if (!candidate) return null;
    if (candidate.name !== name) throw invalidHook();
    return readbackOrRollback(candidate.rowKey);
  };
  let created: unknown;
  try {
    created = await client.saveWebhook(settings);
  } catch (error) {
    let status = getUpstreamErrorStatus(error);
    if (status !== undefined && status < 500 && ![408, 409].includes(status)) throw error;
    let recovered = await recover();
    if (recovered) return recovered;
    throw error;
  }
  let identity = z.object({ rowKey: hookIdSchema }).safeParse(created);
  if (!identity.success) {
    let recovered = await recover();
    if (recovered) return recovered;
    throw invalidHook();
  }
  let hookId = identity.data.rowKey;
  confirmNewId(hookId);
  try {
    return confirmed(created, hookId, name);
  } catch {
    return readbackOrRollback(hookId);
  }
};

export let unregister = async (auth: Auth, saved: unknown) => {
  let registration = parseWithServiceError(
    registrationSchema,
    saved,
    'Invalid Agility CMS webhook registration.'
  );
  if (auth.region !== registration.region) {
    throw createApiServiceError('The Agility CMS region does not match the saved webhook.');
  }
  await removeHook(clientFor(auth, registration), registration.hookId);
};
