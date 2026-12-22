import { getUpstreamErrorStatus, parseWithServiceError } from 'slates';
import { z } from 'zod';
import { BannerbearClient } from '../lib/client';
import { type Connection, reject } from '../lib/contracts';
import { projectApiKeyFingerprint } from '../lib/webhook-identity';

export const assetKind = z.enum([
  'image',
  'collection',
  'video',
  'animated_gif',
  'movie',
  'screenshot'
]);
export const assetUid = z.string().regex(/^[A-Za-z0-9_-]{1,256}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const endpoint = z.url({ protocol: /^https$/ }).refine(value => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return !url.username && !url.password && !url.hash;
});
const target = z.object({
  accountUid: assetUid,
  apiKeyFingerprint: digest,
  webhookDigest: digest,
  kind: assetKind
});
export const registration = target.extend({ hookUid: assetUid, url: endpoint });

type Auth = Connection & { webhookDigest?: string };
const projectAuth = z.object({
  message: z.literal('Authorized'),
  project: z.string().trim().min(1)
});
const createResult = z.object({ uid: assetUid });
const hook = createResult.extend({ url: endpoint, event: z.string(), self: z.string() });
const eventFor = (kind: z.infer<typeof assetKind>) => `${kind}_created`;
const targetId = (value: z.infer<typeof target>) =>
  JSON.stringify([value.accountUid, value.apiKeyFingerprint, value.webhookDigest, value.kind]);

async function getProject(client: BannerbearClient) {
  // The documented project-key /auth response names the project but has no project UID.
  // /account identifies the account, not the project. Bind discovery to the scoped key.
  const { project } = parseWithServiceError(
    projectAuth,
    await client.getProjectAuthorization(),
    'Connect with a Bannerbear V2 Project API Key to manage asset webhooks.'
  );
  const { uid: accountUid } = parseWithServiceError(
    createResult,
    await client.getAccount(),
    'Bannerbear did not return the account UID for the project connection.'
  );
  return { accountUid, project };
}

function isExpectedHook(raw: unknown, hookUid: string, url: string, event: string) {
  const parsed = hook.safeParse(raw);
  return (
    parsed.success &&
    parsed.data.uid === hookUid &&
    parsed.data.self === `https://api.bannerbear.com/v2/webhooks/${hookUid}` &&
    new URL(parsed.data.url).href === new URL(url).href &&
    parsed.data.event === event
  );
}

async function readHook(client: BannerbearClient, hookUid: string) {
  try {
    return { data: await client.getProjectWebhook(hookUid) };
  } catch (error) {
    if (getUpstreamErrorStatus(error) === 404) return null;
    throw error;
  }
}

async function deleteAndConfirm(client: BannerbearClient, hookUid: string) {
  try {
    await client.deleteProjectWebhook(hookUid);
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;
  }
  if (await readHook(client, hookUid))
    reject('Bannerbear still reports the webhook after deletion. Try cleanup again.');
}

// https://developers.bannerbear.com/v2/#authentication and #webhooks
export async function listTargets(auth: Auth, pageToken: unknown) {
  if (pageToken != null)
    reject('Bannerbear project webhook targets do not support pagination.');
  const webhookDigest = digest.safeParse(auth.webhookDigest);
  if (auth.keyType !== 'project' || !webhookDigest.success)
    return { targets: [], nextPageToken: null };
  const client = new BannerbearClient(auth);
  try {
    const { accountUid, project } = await getProject(client);
    const apiKeyFingerprint = projectApiKeyFingerprint(auth.token);
    // V2 creates one hook per event. Separate targets let the runtime retry and
    // clean up each hook independently without replaying a partial batch of creates.
    return {
      targets: assetKind.options.map(kind => {
        const payload = {
          accountUid,
          apiKeyFingerprint,
          webhookDigest: webhookDigest.data,
          kind
        };
        const event = eventFor(kind);
        return {
          webhookTargetIdentifier: targetId(payload),
          name: `${project} — ${event.replaceAll('_', ' ')}`,
          metadata: { project, event },
          webhookTargetPayload: payload,
          targetOwnership: 'multi_user' as const
        };
      }),
      nextPageToken: null
    };
  } catch (error) {
    const status = getUpstreamErrorStatus(error);
    if (status === 403 || status === 404) return { targets: [], nextPageToken: null };
    throw error;
  }
}

export async function registerHook(
  auth: Auth,
  input: {
    webhookTargetPayload: unknown;
    webhookTargetIdentifier: string;
    webhookUrl: string;
  },
  warn: (code: string) => void
) {
  const selected = parseWithServiceError(
    target,
    input.webhookTargetPayload,
    'Invalid Bannerbear webhook target.'
  );
  const url = parseWithServiceError(endpoint, input.webhookUrl, 'Use an HTTPS receive URL.');
  if (
    auth.keyType !== 'project' ||
    auth.webhookDigest !== selected.webhookDigest ||
    projectApiKeyFingerprint(auth.token) !== selected.apiKeyFingerprint ||
    targetId(selected) !== input.webhookTargetIdentifier
  )
    reject('The Bannerbear webhook target does not match the project connection.');
  const client = new BannerbearClient(auth);
  const { accountUid } = await getProject(client);
  if (accountUid !== selected.accountUid)
    reject('The Bannerbear webhook target does not match the connected account.');

  const event = eventFor(selected.kind);
  const created = await client.createProjectWebhook(url, event);
  const { uid: hookUid } = parseWithServiceError(
    createResult,
    created,
    'Bannerbear did not return the created webhook UID. Check the project’s webhooks for this URL and event before retrying.'
  );
  try {
    if (
      !isExpectedHook(created, hookUid, url, event) ||
      !isExpectedHook((await readHook(client, hookUid))?.data, hookUid, url, event)
    )
      reject('Bannerbear did not confirm the requested webhook URL and event.');
  } catch (error) {
    try {
      await deleteAndConfirm(client, hookUid);
    } catch {
      warn('bannerbear_webhook_rollback_unconfirmed');
      reject(
        'Bannerbear webhook verification and cleanup failed. Check the project’s webhooks for this URL and event before retrying.'
      );
    }
    throw error;
  }
  return {
    webhookRegistrationIdentifier: hookUid,
    webhookRegistrationPayload: { ...selected, hookUid, url }
  };
}

export async function unregisterHook(auth: Auth, payload: unknown) {
  const saved = parseWithServiceError(
    registration,
    payload,
    'Invalid saved Bannerbear webhook.'
  );
  if (auth.keyType !== 'project') reject('Cleanup requires a Bannerbear V2 Project API Key.');
  const client = new BannerbearClient(auth);
  const { accountUid } = await getProject(client);
  if (accountUid !== saved.accountUid)
    reject('The saved Bannerbear webhook belongs to a different account.');

  const current = await readHook(client, saved.hookUid);
  if (!current) {
    // V2 has no list endpoint. The original, still-authorized key grants full
    // access to this project's hooks. A different key's 404 cannot prove absence.
    if (projectApiKeyFingerprint(auth.token) === saved.apiKeyFingerprint) return;
    return reject(
      'Bannerbear did not confirm that the webhook is absent from the original project.'
    );
  }
  if (!isExpectedHook(current.data, saved.hookUid, saved.url, eventFor(saved.kind)))
    reject(
      'The saved Bannerbear webhook URL or event has changed; verify it in the project before deleting it.'
    );
  await deleteAndConfirm(client, saved.hookUid);
}
