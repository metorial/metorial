import { randomBytes } from 'node:crypto';
import { createAxios, getUpstreamErrorStatus, parseWithServiceError } from '@slates/provider';
import { z } from 'zod';
import { jiraApiError, jiraServiceError } from '../lib/errors';
import type { JiraAuthState } from '../lib/site';

const HOOK_PATH = '/rest/webhooks/1.0/webhook';
const siteOrigin = z
  .string()
  .regex(/^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.atlassian\.net$/);
const target = z.object({ cloudId: z.uuid(), origin: siteOrigin });
const id = z.string().regex(/^[1-9]\d*$/);
export const jiraHookEvents = ['jira:issue_created', 'jira:issue_updated'] as const;
export const registrationSchema = target.extend({
  hookId: id,
  secret: z.string().regex(/^[a-f0-9]{64}$/)
});
const hookIdentity = z.object({ self: z.url(), name: z.string() });
const created = hookIdentity.extend({
  url: z.string(),
  events: z.array(z.string()),
  enabled: z.literal(true),
  excludeBody: z.literal(false),
  isSigned: z.literal(true)
});
const targetId = (value: z.infer<typeof target>) => value.cloudId;

/** Separate admin REST endpoint; it does not support OAuth or scoped API tokens. */
export class JiraAdminWebhookClient {
  private readonly api;

  constructor(origin: string, token: string) {
    this.api = createAxios({
      baseURL: origin,
      allowAbsoluteUrls: false,
      maxRedirects: 0,
      headers: { Authorization: `Basic ${token}`, Accept: 'application/json' }
    });
    this.api.interceptors.response.use(undefined, error =>
      Promise.reject(jiraApiError(error, 'manage admin webhooks'))
    );
  }

  async site(): Promise<unknown> {
    return (await this.api.get('/_edge/tenant_info')).data;
  }

  async permissions(): Promise<unknown> {
    return (
      await this.api.get('/rest/api/3/mypermissions', {
        params: { permissions: 'ADMINISTER' }
      })
    ).data;
  }

  async create(payload: { name: string; url: string; secret: string }): Promise<unknown> {
    return (
      await this.api.post(HOOK_PATH, {
        ...payload,
        events: jiraHookEvents,
        excludeBody: false
      })
    ).data;
  }

  async list(): Promise<unknown> {
    return (await this.api.get(HOOK_PATH)).data;
  }

  async remove(hookId: string): Promise<void> {
    if (!id.safeParse(hookId).success) throw jiraServiceError('Invalid Jira webhook ID.');
    await this.api.delete(`${HOOK_PATH}/${hookId}`);
  }

  async checkIssue(issueId: string): Promise<void> {
    if (!id.safeParse(issueId).success) throw jiraServiceError('Invalid Jira issue ID.');
    await this.api.get(`/rest/api/3/issue/${issueId}`, { params: { fields: 'project' } });
  }
}

const connect = (auth: JiraAuthState) => {
  if (auth.refreshToken || auth.sites || !/^[A-Za-z0-9+/]+={0,2}$/.test(auth.token)) return;
  if (!Buffer.from(auth.token, 'base64').toString('utf8').includes(':')) return;
  const parsed = target.safeParse({
    cloudId: auth.cloudId,
    origin: auth.siteUrl?.replace(/\/$/, '').toLowerCase()
  });
  if (!parsed.success) return;
  return {
    target: parsed.data,
    client: new JiraAdminWebhookClient(parsed.data.origin, auth.token)
  };
};

const confirmSite = async (client: JiraAdminWebhookClient, cloudId: string) => {
  const response = z.object({ cloudId: z.uuid() }).safeParse(await client.site());
  if (response.data?.cloudId !== cloudId)
    throw jiraServiceError('The Jira site no longer matches the connected Cloud site ID.');
};

export async function listTargets(auth: JiraAuthState, pageToken: unknown) {
  if (pageToken != null)
    throw jiraServiceError('Jira admin webhooks do not support a page token.');
  const result = connect(auth);
  if (!result) return { targets: [], nextPageToken: null };
  try {
    await confirmSite(result.client, result.target.cloudId);
    const permissions = parseWithServiceError(
      z.object({
        permissions: z.object({ ADMINISTER: z.object({ havePermission: z.boolean() }) })
      }),
      await result.client.permissions(),
      'Jira returned an invalid admin permissions response.'
    );
    if (!permissions.permissions.ADMINISTER.havePermission)
      return { targets: [], nextPageToken: null };
    // A scoped token can read permissions but cannot manage this endpoint.
    parseWithServiceError(
      z.array(hookIdentity),
      await result.client.list(),
      'Jira returned an invalid admin webhook listing.'
    );
  } catch (error) {
    if ([401, 403, 404].includes(getUpstreamErrorStatus(error) ?? 0))
      return { targets: [], nextPageToken: null };
    throw error;
  }
  return {
    targets: [
      {
        webhookTargetIdentifier: targetId(result.target),
        webhookTargetPayload: result.target,
        name: new URL(result.target.origin).hostname,
        metadata: { cloudId: result.target.cloudId },
        targetOwnership: 'single_user' as const
      }
    ],
    nextPageToken: null
  };
}

const hookIdFromSelf = (self: string, origin: string) => {
  const parsed = z.url().safeParse(self);
  if (!parsed.success) return;
  const link = new URL(parsed.data);
  if (
    link.origin !== origin ||
    link.username ||
    link.password ||
    !link.pathname.startsWith(`${HOOK_PATH}/`)
  )
    return;
  return id.safeParse(link.pathname.slice(HOOK_PATH.length + 1)).data;
};

const trustedSite = (auth: JiraAuthState, saved: z.infer<typeof target>) => {
  const result = connect(auth);
  if (
    !result ||
    result.target.cloudId !== saved.cloudId ||
    result.target.origin !== saved.origin
  ) {
    throw jiraServiceError('The Jira credential does not match the saved webhook site.');
  }
  return result.client;
};

export async function registerHook(
  auth: JiraAuthState,
  input: {
    webhookTargetIdentifier: string;
    webhookTargetPayload: unknown;
    webhookUrl: string;
  }
) {
  const saved = parseWithServiceError(
    target,
    input.webhookTargetPayload,
    'Invalid Jira webhook target.'
  );
  if (targetId(saved) !== input.webhookTargetIdentifier)
    throw jiraServiceError('The Jira webhook target does not match.');
  const parsedUrl = z.url({ protocol: /^https$/ }).safeParse(input.webhookUrl);
  if (!parsedUrl.success) throw jiraServiceError('Jira requires an HTTPS webhook URL.');
  const url = new URL(parsedUrl.data);
  if (url.username || url.password || url.hash) {
    throw jiraServiceError(
      'Jira requires an HTTPS webhook URL without credentials or a fragment.'
    );
  }
  const client = trustedSite(auth, saved);
  await confirmSite(client, saved.cloudId);
  const secret = randomBytes(32).toString('hex');
  const name = `Issue activity ${randomBytes(12).toString('hex')}`;
  const raw = await client.create({ url: input.webhookUrl, name, secret });
  const hook = created.safeParse(raw).data;
  const hookId = hook && hookIdFromSelf(hook.self, saved.origin);
  if (
    !hook ||
    !hookId ||
    hook.name !== name ||
    hook.url !== input.webhookUrl ||
    hook.events.length !== jiraHookEvents.length ||
    !jiraHookEvents.every(event => hook.events.includes(event))
  ) {
    const entry = hookIdentity.safeParse(raw).data;
    let cleanupId =
      entry?.name === name ? hookIdFromSelf(entry.self, saved.origin) : undefined;
    if (!cleanupId) {
      const listed = parseWithServiceError(
        z.array(hookIdentity),
        await client.list(),
        'Jira did not return an authorized admin webhook listing.'
      );
      const matches = listed.filter(entry => entry.name === name);
      if (matches.length === 1) cleanupId = hookIdFromSelf(matches[0]!.self, saved.origin);
    }
    if (cleanupId) await client.remove(cleanupId);
    throw jiraServiceError(
      'Jira returned a webhook that did not match the requested configuration.'
    );
  }
  return {
    webhookRegistrationIdentifier: hookId,
    webhookRegistrationPayload: { ...saved, hookId, secret }
  };
}

export async function unregisterHook(auth: JiraAuthState, payload: unknown) {
  const saved = parseWithServiceError(
    registrationSchema,
    payload,
    'Invalid saved Jira webhook registration.'
  );
  const client = trustedSite(auth, saved);
  await confirmSite(client, saved.cloudId);
  try {
    await client.remove(saved.hookId);
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;
    const listed = parseWithServiceError(
      z.array(hookIdentity),
      await client.list(),
      'Jira did not return an authorized admin webhook listing.'
    );
    if (
      listed.some(entry => {
        const id = hookIdFromSelf(entry.self, saved.origin);
        return !id || id === saved.hookId;
      })
    )
      throw error;
  }
}

export async function verifyIssueVisibility(
  auth: JiraAuthState,
  saved: z.infer<typeof target>,
  issueId: string
) {
  await trustedSite(auth, saved).checkIssue(issueId);
}
