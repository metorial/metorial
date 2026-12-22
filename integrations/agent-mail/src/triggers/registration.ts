import { createHash } from 'node:crypto';
import { createApiServiceError, getUpstreamErrorStatus, parseWithServiceError } from 'slates';
import { z } from 'zod';
import { type Scope, scopeSchema, type TriggerClient, whoAmISchema } from './client';
import { definitions } from './event-schemas';

const webhookIdSchema = z
  .string()
  .min(1)
  .max(512)
  .refine(value => value !== '.' && value !== '..');
const secretSchema = z
  .string()
  .regex(/^whsec_[A-Za-z0-9+/]+={0,2}$/)
  .refine(value => {
    const raw = value.slice(6);
    const decoded = Buffer.from(raw, 'base64');
    return (
      decoded.length >= 16 &&
      decoded.toString('base64').replace(/=+$/, '') === raw.replace(/=+$/, '')
    );
  });
const urlSchema = z.url({ protocol: /^https$/ }).refine(value => {
  const parsed = new URL(value);
  return !parsed.username && !parsed.password && !parsed.hash;
});
const hookIdentity = z.object({
  webhook_id: webhookIdSchema,
  client_id: z.string().min(1),
  url: urlSchema,
  inbox_id: z.string().optional(),
  pod_id: z.string().optional(),
  inbox_ids: z.array(z.string()).optional(),
  pod_ids: z.array(z.string()).optional()
});
const hookConfig = hookIdentity.extend({
  enabled: z.literal(true),
  event_types: z.array(z.string()),
  secret: secretSchema
});
export const registrationSchema = scopeSchema.extend({
  clientId: z.string().min(1),
  webhookId: webhookIdSchema,
  url: urlSchema,
  secret: secretSchema,
  eventTypes: z.array(z.string().min(1)).min(1)
});
const listSchema = z.object({
  webhooks: z.array(z.object({ webhook_id: webhookIdSchema })),
  next_page_token: z.string().min(1).optional()
});

export const resolveScope = async (client: TriggerClient, configuredPodId?: string) => {
  const auth = parseWithServiceError(
    whoAmISchema,
    await client.whoAmI(),
    'Invalid AgentMail credential identity.'
  );
  const credentialPod = auth.scope_type === 'pod' ? auth.scope_id : auth.pod_id;
  if (
    configuredPodId &&
    auth.scope_type !== 'organization' &&
    configuredPodId !== credentialPod
  ) {
    throw createApiServiceError('The configured AgentMail pod does not match the API key.');
  }
  const configuredOrgPod = auth.scope_type === 'organization' && configuredPodId;
  const scope = parseWithServiceError(
    scopeSchema,
    {
      organizationId: auth.organization_id,
      scope: configuredOrgPod ? 'pod' : auth.scope_type,
      scopeId: configuredOrgPod || auth.scope_id,
      podId: configuredOrgPod || credentialPod || undefined
    },
    'Invalid AgentMail webhook scope.'
  );
  if (scope.scope === 'organization' && scope.scopeId !== scope.organizationId) {
    throw createApiServiceError('AgentMail returned an inconsistent organization identity.');
  }
  const permissions = new Set(auth.permissions);
  const eventTypes = Object.entries(definitions)
    .filter(
      ([type, definition]) =>
        (!definition.permission || permissions.has(definition.permission)) &&
        !(scope.scope === 'inbox' && type === 'domain.verified') &&
        !(scope.scope !== 'organization' && type === 'audit_log.created') &&
        !(type.startsWith('message.received.') && !permissions.has('message_read'))
    )
    .map(([type]) => type);
  return { scope, permissions, eventTypes };
};

export const targetId = (scope: Scope) =>
  JSON.stringify([scope.organizationId, scope.scope, scope.scopeId]);
export const mayRegister = (permissions: Set<string>) =>
  ['webhook_read', 'webhook_create', 'webhook_delete'].every(permission =>
    permissions.has(permission)
  );

const hasScope = (hook: z.infer<typeof hookIdentity>, scope: Scope) => {
  if (scope.scope === 'inbox') {
    return (
      hook.inbox_id === scope.scopeId &&
      (!hook.pod_id || !scope.podId || hook.pod_id === scope.podId) &&
      (hook.inbox_ids ?? []).every(id => id === scope.scopeId) &&
      !hook.pod_ids?.length
    );
  }
  if (scope.scope === 'pod') {
    return (
      hook.pod_id === scope.scopeId &&
      !hook.inbox_id &&
      !hook.inbox_ids?.length &&
      (hook.pod_ids ?? []).every(id => id === scope.scopeId)
    );
  }
  return !hook.pod_id && !hook.inbox_id && !hook.pod_ids?.length && !hook.inbox_ids?.length;
};

const confirmAbsent = async (client: TriggerClient, scope: Scope, webhookId: string) => {
  const seen = new Set<string>();
  let token: string | undefined;
  for (let page = 0; page < 5; page++) {
    const result = parseWithServiceError(
      listSchema,
      await client.list(scope, token),
      'Invalid AgentMail webhook list.'
    );
    if (result.webhooks.some(hook => hook.webhook_id === webhookId)) return false;
    token = result.next_page_token;
    if (token === undefined) return true;
    if (seen.has(token)) break;
    seen.add(token);
  }
  throw createApiServiceError(
    'AgentMail webhook removal could not be verified within the five-page scan limit.'
  );
};

export const register = async (
  client: TriggerClient,
  scope: Scope,
  eventTypes: string[],
  inputUrl: string
) => {
  const url = parseWithServiceError(
    urlSchema,
    inputUrl,
    'AgentMail requires a public HTTPS webhook URL.'
  );
  // AgentMail returns the original resource when the same client_id is retried.
  const clientId = `events-${createHash('sha256')
    .update(JSON.stringify([targetId(scope), url, eventTypes]))
    .digest('hex')
    .slice(0, 40)}`;
  const response = await client.create(scope, url, eventTypes, clientId);
  const hook = hookConfig.safeParse(response);
  if (
    !hook.success ||
    hook.data.url !== url ||
    hook.data.client_id !== clientId ||
    !hasScope(hook.data, scope) ||
    JSON.stringify([...hook.data.event_types].sort()) !==
      JSON.stringify([...eventTypes].sort())
  ) {
    const owned = z
      .object({ webhook_id: webhookIdSchema, client_id: z.literal(clientId) })
      .safeParse(response);
    if (owned.success) await client.delete(scope, owned.data.webhook_id);
    throw createApiServiceError(
      'AgentMail did not confirm the requested webhook configuration.'
    );
  }
  return {
    webhookRegistrationIdentifier: hook.data.webhook_id,
    webhookRegistrationPayload: {
      ...scope,
      webhookId: hook.data.webhook_id,
      clientId,
      url,
      secret: hook.data.secret,
      eventTypes
    }
  };
};

export const unregister = async (
  client: TriggerClient,
  saved: z.infer<typeof registrationSchema>
) => {
  const { scope } = await resolveScope(client);
  const parentOfSavedScope =
    scope.scope === 'organization' ||
    (scope.scope === 'pod' && saved.scope === 'inbox' && scope.scopeId === saved.podId);
  if (
    scope.organizationId !== saved.organizationId ||
    (!parentOfSavedScope && targetId(scope) !== targetId(saved))
  ) {
    throw createApiServiceError(
      'The AgentMail connection does not match the saved webhook scope.'
    );
  }
  try {
    const hook = parseWithServiceError(
      hookIdentity,
      await client.get(saved, saved.webhookId),
      'Invalid AgentMail webhook identity.'
    );
    if (
      hook.webhook_id !== saved.webhookId ||
      hook.client_id !== saved.clientId ||
      hook.url !== saved.url ||
      !hasScope(hook, saved)
    ) {
      throw createApiServiceError(
        'AgentMail returned a different webhook. Refusing to remove it.'
      );
    }
    await client.delete(saved, saved.webhookId);
  } catch (error) {
    if (
      getUpstreamErrorStatus(error) !== 404 ||
      !(await confirmAbsent(client, saved, saved.webhookId))
    )
      throw error;
  }
};
