import {
  getUpstreamErrorStatus,
  parseWithServiceError,
  timingSafeStringEqual
} from '@slates/provider';
import { z } from 'zod';
import type { PipedriveClient } from '../lib/client';
import { pipedriveServiceError } from '../lib/errors';
import { numericId, webhookType } from './event-schemas';

export const webhookUser = 'pipedrive-webhook';
export const callbackUrlSchema = z.url({ protocol: /^https$/ }).pipe(
  z.string().refine(value => {
    const { username, password } = new URL(value);
    return !username && !password;
  })
);
export const targetSchema = z.object({
  companyId: numericId,
  userId: numericId,
  oauthClientId: z.string().min(1).optional()
});
export const registrationSchema = targetSchema.extend({
  webhookId: numericId,
  password: z.string().regex(/^[a-f0-9]{64}$/),
  webhookType,
  callbackUrl: callbackUrlSchema.optional(),
  replacementUnconfirmed: z.literal(true).optional()
});
type Registration = z.infer<typeof registrationSchema>;
type Recovery = Registration & { callbackUrl: string };

const dealHook = z.object({
  id: numericId,
  company_id: numericId,
  owner_id: numericId,
  user_id: numericId,
  subscription_url: z.string(),
  event_object: z.literal('deal'),
  event_action: z.literal('*'),
  is_active: z.union([z.literal(1), z.literal(0)]),
  version: z.literal('2.0'),
  type: webhookType
});
export const createdHook = z.object({
  success: z.literal(true),
  data: dealHook.extend({ is_active: z.literal(1) })
});
const hookList = z.object({
  success: z.literal(true),
  data: z
    .array(
      z
        .object({
          id: numericId,
          subscription_url: z.string(),
          remove_time: z.iso.datetime({ offset: true }).nullable().optional(),
          name: z.string().optional(),
          http_auth_user: z.string().nullable().optional(),
          http_auth_password: z.string().nullable().optional()
        })
        .passthrough()
    )
    .nullable()
});

export const belongsTo = (
  hook: z.infer<typeof dealHook>,
  target: z.infer<typeof targetSchema>,
  url: string
) =>
  hook.subscription_url === url &&
  hook.company_id === target.companyId &&
  hook.owner_id === target.userId &&
  hook.user_id === target.userId;

export const createProviderHook = (
  client: PipedriveClient,
  url: string,
  password: string,
  name = 'Deal events'
) =>
  client.createWebhook({
    name,
    subscription_url: url,
    version: '2.0',
    event_action: '*',
    event_object: 'deal',
    http_auth_user: webhookUser,
    http_auth_password: password
  });

export const scheduledRegistration = (registration: Registration) => ({
  webhookRegistrationIdentifier: String(registration.webhookId),
  webhookRegistrationPayload: registration,
  // The provider does not give these hooks an expiry date. Use the hub's renewal
  // scheduling as a periodic existence check, not as permission to rotate hooks.
  renewAfter: new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString()
});

const recoveryName = (saved: Recovery) => `Deal events (replacement for ${saved.webhookId})`;

export const findOwnedSubscription = async (client: PipedriveClient, saved: Recovery) => {
  const { data } = parseWithServiceError(
    hookList,
    await client.getWebhooks(),
    'Pipedrive did not return a usable webhook list.'
  );
  // An inactive hook may only be temporarily banned. Only consider a missing hook
  // or a hook with a documented removal time as eligible for replacement.
  const remaining = (data ?? []).filter(hook => hook.remove_time == null);
  const original = remaining.find(hook => hook.id === saved.webhookId);
  const atThisUrl = remaining.filter(hook => hook.subscription_url === saved.callbackUrl);
  const candidate = original ?? (atThisUrl.length === 1 ? atThisUrl[0] : undefined);
  if (!candidate && !atThisUrl.length) return null;

  const parsed = dealHook.safeParse(candidate);
  if (
    !candidate ||
    !parsed.success ||
    atThisUrl.length !== 1 ||
    !belongsTo(parsed.data, saved, saved.callbackUrl) ||
    parsed.data.type !== saved.webhookType ||
    (!original &&
      (candidate.name !== recoveryName(saved) ||
        candidate.http_auth_user !== webhookUser ||
        !timingSafeStringEqual(saved.password, candidate.http_auth_password)))
  ) {
    throw pipedriveServiceError(
      'Pipedrive returned a conflicting deal webhook. Confirm and remove the conflict before re-enabling events.'
    );
  }
  return parsed.data.id;
};

export const recoverWebhook = async (
  client: PipedriveClient,
  saved: Recovery,
  warn: (reason: string) => void,
  removeHook: (id: number) => Promise<void>
) => {
  const { replacementUnconfirmed, ...registration } = saved;
  const hookId = await findOwnedSubscription(client, saved);
  // A retry can adopt an earlier replacement only after confirming its exact
  // target, URL, event configuration and per-registration Basic credentials.
  if (hookId !== null) return scheduledRegistration({ ...registration, webhookId: hookId });

  const unconfirmed = () => {
    warn('pipedrive_webhook_replacement_unconfirmed');
    return scheduledRegistration({ ...registration, replacementUnconfirmed: true });
  };
  // No idempotency key is documented for POST /webhooks. If a call's outcome
  // was unknown, recheck for the replacement but do not send a second POST.
  if (replacementUnconfirmed) return unconfirmed();

  let response: Awaited<ReturnType<typeof createProviderHook>>;
  try {
    response = await createProviderHook(
      client,
      saved.callbackUrl,
      saved.password,
      recoveryName(saved)
    );
  } catch (error) {
    const status = getUpstreamErrorStatus(error);
    if (status && status >= 400 && status < 500 && status !== 408) throw error;
    return unconfirmed();
  }
  const created = createdHook.safeParse(response);
  if (
    !created.success ||
    !belongsTo(created.data.data, saved, saved.callbackUrl) ||
    created.data.data.type !== saved.webhookType ||
    created.data.data.id === saved.webhookId
  ) {
    const id = numericId.safeParse(response?.data?.id);
    if (!id.success || id.data === saved.webhookId) return unconfirmed();
    try {
      await removeHook(id.data);
    } catch {
      return unconfirmed();
    }
    throw pipedriveServiceError(
      'Pipedrive did not confirm the requested replacement webhook.'
    );
  }
  return scheduledRegistration({ ...registration, webhookId: created.data.data.id });
};
