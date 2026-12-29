import { randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  type SlateWebhookTarget
} from 'slates';
import { z } from 'zod';
import { GiteaClient } from '../lib/client';

type Auth = ConstructorParameters<typeof GiteaClient>[0];
export const hookEvents = ['push', 'issues', 'pull_request'] as const;
// Gitea expands the unsuffixed API inputs to include labels, comments and other
// events. The response and delivery headers use the canonical event names.
const hookRegistrationEvents = ['push', 'issues_only', 'pull_request_only'] as const;
const id = z.number().int().positive();
const repoSchema = z.object({
  id,
  name: z.string().min(1),
  owner: z.object({ login: z.string().min(1) }),
  archived: z.boolean().optional(),
  permissions: z.object({ admin: z.boolean() }).optional()
});
const targetSchema = z.object({ instanceUrl: z.url(), repositoryId: id });
export const registrationSchema = targetSchema.extend({
  hookId: id,
  secret: z.string().min(1)
});
export const targetIdentifier = (target: z.infer<typeof targetSchema>) =>
  JSON.stringify([target.instanceUrl, target.repositoryId]);

const maxPages = 10;
const orgBudget = 40;
const orgToken = z.object({
  orgPage: z.number().int().min(1).max(orgBudget),
  index: z.number().int().min(0).max(49),
  repoPage: z.number().int().min(1).max(orgBudget),
  step: z.number().int().min(1).max(orgBudget)
});
const orgSchema = z.object({
  name: z.string().min(1).optional(),
  username: z.string().min(1).optional()
});
const permissionDenied = (error: unknown) =>
  [403, 404].includes(getUpstreamErrorStatus(error) ?? 0);

export async function listTargets(
  auth: Auth,
  pageToken: unknown,
  warn: (entry: object) => void
) {
  const client = new GiteaClient(auth);
  const parsedPage =
    pageToken == null
      ? 1
      : parseWithServiceError(
          z.union([z.number().int().min(1).max(maxPages), orgToken]),
          pageToken,
          'Invalid Gitea repository page.'
        );
  let response = { data: [] as unknown, hasNext: false };
  let nextPageToken: number | z.infer<typeof orgToken> | null = null;
  let isPartial = false;
  if (typeof parsedPage === 'number') {
    response = await client.listWebhookRepositories(parsedPage);
    isPartial = response.hasNext && parsedPage === maxPages;
    nextPageToken =
      response.hasNext && !isPartial
        ? parsedPage + 1
        : { orgPage: 1, index: 0, repoPage: 1, step: 1 };
  } else {
    const page = parsedPage;
    let organizations: Awaited<ReturnType<GiteaClient['listWebhookOrganizations']>>;
    try {
      organizations = await client.listWebhookOrganizations(page.orgPage);
    } catch (error) {
      if (!permissionDenied(error)) throw error;
      return { targets: [], nextPageToken: null, isPartial: false };
    }
    const orgs = parseWithServiceError(
      z.array(orgSchema).max(50),
      organizations.data,
      'Gitea returned an invalid organization list.'
    );
    const organization = orgs[page.index];
    if (organization) {
      const name = organization.name ?? organization.username;
      if (!name) throw createApiServiceError('Gitea did not return an organization name.');
      try {
        response = await client.listWebhookRepositories(page.repoPage, name);
      } catch (error) {
        if (!permissionDenied(error)) throw error;
      }
    }
    const next = response.hasNext
      ? { ...page, repoPage: page.repoPage + 1 }
      : page.index + 1 < orgs.length
        ? { ...page, index: page.index + 1, repoPage: 1 }
        : organizations.hasNext
          ? { ...page, orgPage: page.orgPage + 1, index: 0, repoPage: 1 }
          : null;
    isPartial = next !== null && page.step === orgBudget;
    nextPageToken = next && !isPartial ? { ...next, step: page.step + 1 } : null;
  }
  const repositories = parseWithServiceError(
    z.array(repoSchema),
    response.data,
    'Gitea returned an invalid repository list.'
  );
  const targets: SlateWebhookTarget[] = [];
  const seen = new Set<number>();
  for (const repo of repositories) {
    if (repo.archived || !repo.permissions?.admin || seen.has(repo.id)) continue;
    seen.add(repo.id);
    const target = { instanceUrl: client.baseUrl, repositoryId: repo.id };
    targets.push({
      webhookTargetIdentifier: targetIdentifier(target),
      webhookTargetPayload: target,
      metadata: target,
      name: `${repo.owner.login}/${repo.name}`,
      targetOwnership: 'multi_user'
    });
  }
  if (isPartial)
    warn({
      reason: 'gitea_webhook_discovery_limit',
      message: 'Stopped scanning at the Gitea repository discovery limit.'
    });
  return { targets, nextPageToken, isPartial };
}

async function resolveRepo(client: GiteaClient, target: z.infer<typeof targetSchema>) {
  if (client.baseUrl !== target.instanceUrl)
    throw createApiServiceError('The Gitea connection does not match the saved instance.');
  const repo = parseWithServiceError(
    repoSchema,
    await client.getWebhookRepository(target.repositoryId),
    'Gitea returned an invalid repository.'
  );
  if (repo.id !== target.repositoryId)
    throw createApiServiceError(
      'Gitea returned a different repository than the saved target.'
    );
  return repo;
}

async function removeHook(
  client: GiteaClient,
  repo: z.infer<typeof repoSchema>,
  hookId: number
) {
  try {
    await client.deleteRepositoryHook(repo.owner.login, repo.name, hookId);
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;
    for (let page = 1; page <= maxPages; page++) {
      const response = await client.listRepositoryHooks(repo.owner.login, repo.name, page);
      const hooks = parseWithServiceError(
        z.array(z.object({ id })),
        response.data,
        'Gitea returned an invalid webhook list.'
      );
      if (hooks.some(hook => hook.id === hookId)) throw error;
      // The hooks list sends only X-Total-Count, no Link header, so an empty page ends it.
      // https://github.com/go-gitea/gitea/blob/v1.26.0/routers/api/v1/repo/hook.go
      if (!hooks.length) return;
    }
    throw error;
  }
}

export async function registerHook(
  auth: Auth,
  input: {
    webhookTargetIdentifier: string;
    webhookTargetPayload: unknown;
    webhookUrl: string;
  }
) {
  const target = parseWithServiceError(
    targetSchema,
    input.webhookTargetPayload,
    'Invalid Gitea webhook target.'
  );
  if (input.webhookTargetIdentifier !== targetIdentifier(target))
    throw createApiServiceError(
      'Gitea repository does not match the selected webhook target.'
    );
  const url = z.url().safeParse(input.webhookUrl);
  if (!url.success || new URL(url.data).protocol !== 'https:')
    throw createApiServiceError('Gitea webhooks require an HTTPS receive URL.');
  const client = new GiteaClient(auth);
  const repo = await resolveRepo(client, target);
  if (repo.archived)
    throw createApiServiceError('Archived Gitea repositories cannot register hooks.');
  const secret = randomBytes(32).toString('hex');
  const response = await client.createRepositoryHook(repo.owner.login, repo.name, {
    active: true,
    type: 'gitea',
    events: hookRegistrationEvents,
    // Gitea's generic hooks API creates POST hooks and doesn't echo the signing secret.
    config: { url: url.data, content_type: 'json', secret }
  });
  const hookId = z.object({ id }).safeParse(response);
  const hook = z
    .object({
      active: z.literal(true),
      type: z.literal('gitea'),
      events: z.array(z.string()),
      config: z.object({
        url: z.literal(url.data),
        content_type: z.literal('json'),
        http_method: z.literal('POST').optional()
      }),
      branch_filter: z.union([z.literal(''), z.literal('*'), z.literal('**')]).optional()
    })
    .safeParse(response);
  if (
    !hookId.success ||
    !hook.success ||
    hook.data.events.length !== hookEvents.length ||
    !hookEvents.every(event => hook.data.events.includes(event))
  ) {
    if (hookId.success) await removeHook(client, repo, hookId.data.id);
    throw createApiServiceError('Gitea returned an unexpected webhook configuration.');
  }
  return {
    webhookRegistrationIdentifier: String(hookId.data.id),
    webhookRegistrationPayload: { ...target, hookId: hookId.data.id, secret }
  };
}

export async function unregisterHook(auth: Auth, payload: unknown) {
  const saved = parseWithServiceError(
    registrationSchema,
    payload,
    'Invalid saved Gitea webhook.'
  );
  const client = new GiteaClient(auth);
  await removeHook(client, await resolveRepo(client, saved), saved.hookId);
}
