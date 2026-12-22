import { randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  isApiErrorRecord,
  parseWithServiceError,
  type SlateWebhookTarget
} from 'slates';
import { z } from 'zod';
import { GitHubActionsClient, githubRateLimitedCode } from '../lib/client';

export const hookEvents = ['workflow_run', 'workflow_job'] as const;
const id = z.number().int().positive();
const ownerName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/);
const repoName = z
  .string()
  .regex(/^[A-Za-z0-9_.-]+$/)
  .refine(name => name !== '.' && name !== '..');
const repositorySchema = z.object({
  id,
  name: repoName,
  owner: z.object({ login: ownerName }),
  archived: z.boolean()
});
const targetSchema = z.object({ repositoryId: id, owner: ownerName, repo: repoName });
export const registrationSchema = targetSchema.extend({
  hookId: id,
  secret: z.string().min(1)
});
export const targetIdentifier = (repositoryId: number) =>
  JSON.stringify(['https://github.com', repositoryId]);

const maxPages = 10;
const maxProbes = 50;
const pageSchema = z.number().int().min(1).max(maxPages);
const discoveryTokenSchema = z.union([
  z.object({ page: pageSchema, probes: z.number().int().min(0).max(maxProbes) }),
  // An in-flight scan from before probing began may still have a numeric token.
  pageSchema.transform(page => ({ page, probes: 0 }))
]);
export async function listTargets(
  token: string,
  pageToken: unknown,
  warn: (entry: object) => void
) {
  const saved =
    pageToken == null
      ? { page: 1, probes: 0 }
      : parseWithServiceError(
          discoveryTokenSchema,
          pageToken,
          'Invalid GitHub Actions repository page token.'
        );
  const { page } = saved;
  let { probes } = saved;
  const client = new GitHubActionsClient(token);
  const response = await client.listWebhookRepositories(page);
  const more = response.nextPage;
  if (more !== undefined && more !== page + 1)
    throw createApiServiceError('GitHub returned an unexpected repository page.');
  const repositories = parseWithServiceError(
    z.array(
      repositorySchema.extend({
        permissions: z.object({ admin: z.boolean().optional() }).optional()
      })
    ),
    response.data,
    'GitHub returned an invalid repository list.'
  );
  const targets: SlateWebhookTarget[] = [];
  const seen = new Set<number>();
  let unprobed = 0;
  for (const repo of repositories) {
    if (repo.archived || seen.has(repo.id)) continue;
    seen.add(repo.id);
    if (!repo.permissions?.admin) {
      if (probes >= maxProbes) {
        unprobed++;
        continue;
      }
      probes++;
      try {
        // Custom roles may grant hook access without admin. Creation verifies write access.
        await client.listRepositoryHooks(repo.owner.login, repo.name, 1, 1);
      } catch (error) {
        const status = getUpstreamErrorStatus(error);
        const data = isApiErrorRecord(error) ? error.data : undefined;
        const rateLimited =
          isApiErrorRecord(data) && data.upstreamCode === githubRateLimitedCode;
        if ((status === 403 || status === 404) && !rateLimited) continue;
        throw error;
      }
    }
    targets.push({
      webhookTargetIdentifier: targetIdentifier(repo.id),
      name: `${repo.owner.login}/${repo.name}`,
      metadata: { repositoryId: repo.id },
      webhookTargetPayload: {
        repositoryId: repo.id,
        owner: repo.owner.login,
        repo: repo.name
      },
      // Another credential that can see the same repo may lack Actions access.
      targetOwnership: 'single_user'
    });
  }
  if (unprobed > 0) {
    warn({
      reason: 'github_actions_webhook_probe_limit',
      message: 'Skipped repositories after reaching the GitHub webhook access probe limit.',
      skipped: unprobed,
      limit: maxProbes
    });
  }
  const atPageLimit = more !== undefined && page === maxPages;
  if (atPageLimit)
    warn({
      reason: 'github_actions_webhook_discovery_limit',
      message: 'Only the first 1,000 GitHub repositories were checked.'
    });
  return {
    targets,
    nextPageToken: more !== undefined && !atPageLimit ? { page: more, probes } : null,
    isPartial: unprobed > 0 || atPageLimit
  };
}

async function resolveRepository(
  client: GitHubActionsClient,
  target: z.infer<typeof targetSchema>
) {
  const repo = parseWithServiceError(
    repositorySchema,
    await client.getWebhookRepository(target.owner, target.repo),
    'GitHub returned an invalid repository.'
  );
  if (repo.id !== target.repositoryId)
    throw createApiServiceError('GitHub repository identity changed.');
  return repo;
}

async function removeHook(
  client: GitHubActionsClient,
  repo: z.infer<typeof repositorySchema>,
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
        'GitHub returned an invalid webhook list.'
      );
      if (hooks.some(hook => hook.id === hookId)) throw error;
      if (response.nextPage === undefined) return;
      if (response.nextPage !== page + 1) throw error;
    }
    throw error;
  }
}

export async function registerHook(
  token: string,
  input: {
    webhookTargetIdentifier: string;
    webhookTargetPayload: unknown;
    webhookUrl: string;
  }
) {
  const target = parseWithServiceError(
    targetSchema,
    input.webhookTargetPayload,
    'Invalid GitHub Actions webhook target.'
  );
  if (targetIdentifier(target.repositoryId) !== input.webhookTargetIdentifier)
    throw createApiServiceError(
      'GitHub repository does not match the selected webhook target.'
    );
  const url = z.url().safeParse(input.webhookUrl);
  if (!url.success || new URL(url.data).protocol !== 'https:')
    throw createApiServiceError('GitHub Actions webhooks require an HTTPS receive URL.');
  const client = new GitHubActionsClient(token);
  const repo = await resolveRepository(client, target);
  if (repo.archived)
    throw createApiServiceError('Archived GitHub repositories cannot register hooks.');
  const secret = randomBytes(32).toString('hex');
  const response = await client.createRepositoryHook(repo.owner.login, repo.name, {
    name: 'web',
    active: true,
    events: hookEvents,
    config: { url: url.data, content_type: 'json', insecure_ssl: '0', secret }
  });
  const hookId = z.object({ id }).safeParse(response);
  const hook = z
    .object({
      active: z.literal(true),
      events: z.array(z.string()),
      config: z.object({
        url: z.literal(url.data),
        content_type: z.literal('json'),
        insecure_ssl: z.union([z.literal('0'), z.literal(0)])
      })
    })
    .safeParse(response);
  if (
    !hookId.success ||
    !hook.success ||
    hook.data.events.length !== hookEvents.length ||
    !hookEvents.every(event => hook.data.events.includes(event))
  ) {
    if (hookId.success) await removeHook(client, repo, hookId.data.id);
    throw createApiServiceError('GitHub returned an unexpected webhook configuration.');
  }
  return {
    webhookRegistrationIdentifier: String(hookId.data.id),
    webhookRegistrationPayload: {
      repositoryId: repo.id,
      owner: repo.owner.login,
      repo: repo.name,
      hookId: hookId.data.id,
      secret
    }
  };
}

export async function unregisterHook(token: string, payload: unknown) {
  const saved = parseWithServiceError(
    registrationSchema,
    payload,
    'Invalid saved GitHub Actions webhook.'
  );
  const client = new GitHubActionsClient(token);
  await removeHook(client, await resolveRepository(client, saved), saved.hookId);
}
