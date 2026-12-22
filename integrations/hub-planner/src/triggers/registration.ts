import { createHash, randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  timingSafeStringEqual
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { topics } from './event-schemas';

const subscriptionId = z.string().regex(/^[a-f0-9]{24}$/i);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const companyId = z.string().min(1);
const url = z.url({ protocol: /^https$/ }).refine(value => {
  if (!URL.canParse(value)) return false;
  const parsed = new URL(value);
  return !parsed.username && !parsed.password && !parsed.hash;
});
const hookIdentity = z.object({ _id: subscriptionId, companyId });
const upstreamHook = hookIdentity.extend({
  event: z.string(),
  target_url: z.string(),
  authorization_token: z.string().nullish()
});
const target = z.object({
  event: topics,
  accountId: companyId.optional(),
  credential: digest
});
export const registration = target.omit({ accountId: true }).extend({
  subscriptionId,
  companyId,
  url,
  secret: digest
});

const credentialId = (token: string) =>
  createHash('sha256').update('hub-planner:subscription:').update(token.trim()).digest('hex');
const targetId = (value: z.infer<typeof target>) => `${value.credential}:${value.event}`;
const api = (token: string | undefined) => {
  if (!token?.trim())
    throw createApiServiceError(
      'Connect a Hub Planner read/write API key to manage webhooks.'
    );
  return { client: new Client({ token }), credential: credentialId(token) };
};
const listHooks = async (client: Client) => {
  const hooks = parseWithServiceError(
    z.array(hookIdentity),
    await client.listWebhookSubscriptions(),
    'Hub Planner returned an invalid webhook subscription list.'
  );
  const accountId = hooks[0]?.companyId;
  if (hooks.some(hook => hook.companyId !== accountId))
    throw createApiServiceError('Hub Planner returned subscriptions for different accounts.');
  return { hooks, accountId };
};

export async function listTargets(token: string | undefined, pageToken: unknown) {
  if (pageToken !== null)
    throw createApiServiceError('Invalid Hub Planner webhook page token.');
  const { client, credential } = api(token);
  const scope = await listHooks(client).catch((error: unknown) => {
    if ([403, 404].includes(getUpstreamErrorStatus(error) ?? 0)) return null;
    throw error;
  });
  if (!scope) return { targets: [], nextPageToken: null };
  // The account-scoped subscription list may be empty and there is no account identity API.
  // Use one target per credential and event so a newly created hook does not change its target ID.
  return {
    targets: topics.options.map(event => {
      const payload = {
        event,
        credential,
        ...(scope.accountId ? { accountId: scope.accountId } : {})
      };
      return {
        name: `Hub Planner ${event}`,
        webhookTargetIdentifier: targetId(payload),
        webhookTargetPayload: payload,
        targetOwnership: 'single_user' as const,
        metadata: { event }
      };
    }),
    nextPageToken: null
  };
}

export async function register(
  token: string | undefined,
  input: { webhookTargetPayload: unknown; webhookTargetIdentifier: string; webhookUrl: string }
) {
  const data = parseWithServiceError(
    target,
    input.webhookTargetPayload,
    'Invalid Hub Planner webhook target.'
  );
  const { client, credential } = api(token);
  if (credential !== data.credential || targetId(data) !== input.webhookTargetIdentifier)
    throw createApiServiceError(
      'Hub Planner webhook target no longer matches the connection.'
    );
  const receiver = parseWithServiceError(
    url,
    input.webhookUrl,
    'Use an HTTPS Hub Planner webhook URL.'
  );
  const before = await listHooks(client);
  if (before.accountId && data.accountId && before.accountId !== data.accountId)
    throw createApiServiceError('The Hub Planner webhook belongs to a different account.');
  const secret = randomBytes(32).toString('hex');
  const expectedAccount = before.accountId ?? data.accountId;
  const matchesRequest = (hook: z.infer<typeof upstreamHook>) =>
    (!expectedAccount || hook.companyId === expectedAccount) &&
    hook.event === data.event &&
    hook.target_url === receiver &&
    timingSafeStringEqual(secret, hook.authorization_token);
  const wasPresent = (id: string) => before.hooks.some(existing => existing._id === id);
  const findCreated = async () => {
    const listed = z.array(z.unknown()).safeParse(await client.listWebhookSubscriptions());
    if (!listed.success) return;
    for (const item of listed.data) {
      const hook = upstreamHook.safeParse(item);
      if (hook.success && !wasPresent(hook.data._id) && matchesRequest(hook.data))
        return hook.data._id;
    }
  };
  let raw: unknown;
  try {
    raw = await client.createWebhookSubscription({
      event: data.event,
      target_url: receiver,
      authorization_token: secret
    });
  } catch (error) {
    const status = getUpstreamErrorStatus(error);
    if (status === undefined || status === 408 || status >= 500) {
      // A timed-out POST may have committed; only remove a new, exactly matching hook.
      const orphan = await findCreated().catch(() => undefined);
      if (orphan) await client.deleteWebhookSubscription(orphan);
    }
    throw error;
  }
  const hook = upstreamHook.safeParse(raw);
  if (!hook.success || !matchesRequest(hook.data) || wasPresent(hook.data._id)) {
    const createdId = z.object({ _id: subscriptionId }).safeParse(raw);
    const rollback =
      createdId.success && !wasPresent(createdId.data._id)
        ? createdId.data._id
        : await findCreated();
    if (rollback) await client.deleteWebhookSubscription(rollback);
    throw createApiServiceError(
      'Hub Planner did not confirm the requested webhook subscription.'
    );
  }
  return {
    webhookRegistrationIdentifier: hook.data._id,
    webhookRegistrationPayload: {
      subscriptionId: hook.data._id,
      companyId: hook.data.companyId,
      event: data.event,
      credential,
      url: receiver,
      secret
    }
  };
}

export async function unregister(token: string | undefined, saved: unknown) {
  const data = parseWithServiceError(
    registration,
    saved,
    'Invalid saved Hub Planner webhook.'
  );
  const { client, credential } = api(token);
  const check = async (accountAlreadyVerified = false) => {
    const { accountId, hooks } = await listHooks(client);
    if (
      accountId
        ? accountId !== data.companyId
        : !accountAlreadyVerified && credential !== data.credential
    )
      throw createApiServiceError('Cannot confirm access to the Hub Planner webhook account.');
    return hooks.some(hook => hook._id === data.subscriptionId);
  };
  if (!(await check())) return;
  try {
    await client.deleteWebhookSubscription(data.subscriptionId);
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404 || (await check(true))) throw error;
  }
}
