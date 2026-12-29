import { randomBytes, randomUUID } from 'node:crypto';
import { parseWithServiceError } from 'slates';
import { z } from 'zod';
import { GitLabClient } from '../lib/client';
import { getGitLabErrorStatus, gitLabServiceError } from '../lib/errors';

const pageSize = 100;
export const MAX_PROJECT_PAGES = 10;

const projectId = z.int().positive();
const instanceUrl = z.url({ protocol: /^https?$/ });
const targetSchema = z.object({ instanceUrl, projectId });
const projectSchema = z.object({
  id: projectId,
  path_with_namespace: z.string().min(1)
});
const hookIdSchema = z.object({ id: z.int().positive() });

export const registrationSchema = targetSchema.extend({
  hookId: z.int().positive(),
  // GitLab builds web_url and X-Gitlab-Instance from its own configured URL, which can
  // differ from the connected one. Registrations saved before this field do not have it.
  senderOrigin: z.string().optional(),
  signingToken: z.string().regex(/^whsec_[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/)
});

const disabledEvents = [
  'confidential_issues_events',
  'confidential_note_events',
  'deployment_events',
  'duo_flow_callback_enabled',
  'feature_flag_events',
  'job_events',
  'milestone_events',
  'note_events',
  'releases_events',
  'repository_update_events',
  'resource_access_token_events',
  'resource_deploy_token_events',
  'tag_push_events',
  'wiki_page_events'
];
const hookSchema = hookIdSchema
  .extend({
    project_id: projectId,
    url: z.string(),
    enable_ssl_verification: z.literal(true),
    signing_token_present: z.literal(true),
    token_present: z.literal(false).optional(),
    alert_status: z.literal('executable'),
    disabled_until: z.null().optional(),
    push_events_branch_filter: z.union([z.literal(''), z.null()]).optional(),
    custom_webhook_template: z.union([z.literal(''), z.null()]).optional(),
    push_events: z.literal(true),
    issues_events: z.literal(true),
    merge_requests_events: z.literal(true),
    pipeline_events: z.literal(true)
  })
  .passthrough();

interface GitLabAuth {
  token: string;
  instanceUrl: string;
}

type Target = z.infer<typeof targetSchema>;
type Page = Awaited<ReturnType<GitLabClient['listWebhookProjects']>>;

export const targetIdentifier = (target: Target) =>
  JSON.stringify([target.instanceUrl, target.projectId]);

const authInstance = (auth: GitLabAuth) => {
  const parsed = instanceUrl.safeParse(auth.instanceUrl);
  if (!parsed.success) throw gitLabServiceError('A valid GitLab instance URL is required.');
  const url = new URL(parsed.data);
  if (url.username || url.password || url.search || url.hash) {
    throw gitLabServiceError(
      'The GitLab instance URL must not contain credentials, a query, or a fragment.'
    );
  }
  return url.href.replace(/\/+$/, '');
};

const nextPage = (result: Page, count: number, current: number): number | null => {
  if (result.nextPage) {
    if (result.nextPage !== String(current + 1)) {
      throw gitLabServiceError('GitLab returned an invalid next page.');
    }
    return current + 1;
  }
  if (result.link) return /;\s*rel="next"/.test(result.link) ? current + 1 : null;
  // GitLab.com may omit pagination headers. A full page is not proof of exhaustion.
  return count >= pageSize ? current + 1 : null;
};

export const listWebhookTargets = async (
  auth: GitLabAuth,
  pageToken: unknown,
  warn: (reason: string) => void
) => {
  const url = authInstance(auth);
  const page =
    pageToken === null
      ? 1
      : parseWithServiceError(
          z.object({
            instanceUrl: z.literal(url),
            page: z.int().min(2).max(MAX_PROJECT_PAGES)
          }),
          pageToken,
          'Invalid GitLab discovery page token.'
        ).page;
  const client = new GitLabClient({ ...auth, instanceUrl: url });
  const response = await client.listWebhookProjects(page, pageSize);
  const projects = parseWithServiceError(
    z.array(projectSchema),
    response.items,
    'GitLab returned an invalid project discovery page.'
  );
  const next = nextPage(response, projects.length, page);
  const isPartial = next !== null && page === MAX_PROJECT_PAGES;
  if (isPartial) warn('gitlab_webhook_discovery_page_limit');
  const targets = Array.from(
    new Map(projects.map(project => [project.id, project])).values()
  ).map(project => {
    const target = { instanceUrl: url, projectId: project.id };
    return {
      webhookTargetIdentifier: targetIdentifier(target),
      webhookTargetPayload: target,
      targetOwnership: 'multi_user' as const,
      name: project.path_with_namespace,
      metadata: { projectId: project.id, projectPath: project.path_with_namespace }
    };
  });
  return {
    targets,
    nextPageToken: next && !isPartial ? { instanceUrl: url, page: next } : null,
    ...(isPartial ? { isPartial } : {})
  };
};

const findProjectHook = async (
  client: GitLabClient,
  projectId: number,
  matches: (hook: z.infer<typeof listedHookSchema>) => boolean
) => {
  for (let page = 1; page <= 5; page++) {
    const response = await client.listProjectWebhooks(projectId, page, pageSize);
    const hooks = parseWithServiceError(
      z.array(listedHookSchema),
      response.items,
      'GitLab returned an invalid project webhook list.'
    );
    const hook = hooks.find(matches);
    if (hook) return hook;
    if (!nextPage(response, hooks.length, page)) return null;
  }
  throw gitLabServiceError('Could not confirm GitLab webhook state within the page limit.');
};

const listedHookSchema = hookIdSchema.extend({ name: z.string().nullish(), url: z.string() });

export const registerWebhook = async (
  auth: GitLabAuth,
  input: { webhookTargetIdentifier: string; webhookTargetPayload: unknown; webhookUrl: string }
) => {
  const target = parseWithServiceError(
    targetSchema,
    input.webhookTargetPayload,
    'Invalid GitLab webhook target.'
  );
  const url = authInstance(auth);
  if (
    target.instanceUrl !== url ||
    targetIdentifier(target) !== input.webhookTargetIdentifier
  ) {
    throw gitLabServiceError(
      'The GitLab webhook target does not match the connected instance.'
    );
  }
  const endpoint = parseWithServiceError(
    z.url({ protocol: /^https$/ }),
    input.webhookUrl,
    'GitLab webhooks require an HTTPS callback URL.'
  );
  const endpointUrl = new URL(endpoint);
  if (endpointUrl.username || endpointUrl.password || endpointUrl.hash) {
    throw gitLabServiceError(
      'The GitLab callback URL must not contain credentials or a fragment.'
    );
  }
  const client = new GitLabClient({ ...auth, instanceUrl: url });
  const project = parseWithServiceError(
    projectSchema.extend({ web_url: z.url() }),
    await client.getProject(target.projectId),
    'GitLab returned an invalid webhook project.'
  );
  if (project.id !== target.projectId)
    throw gitLabServiceError('The GitLab project identity changed.');

  const signingToken = `whsec_${randomBytes(32).toString('base64')}`;
  const name = `Project events ${randomUUID()}`;
  const hook = hookIdSchema.safeParse(
    await client.createProjectWebhook(target.projectId, {
      name,
      url: endpoint,
      signingToken,
      enableSslVerification: true,
      pushEvents: true,
      issuesEvents: true,
      mergeRequestsEvents: true,
      pipelineEvents: true,
      confidentialIssuesEvents: false
    })
  );
  if (!hook.success) {
    const created = await findProjectHook(
      client,
      target.projectId,
      item => item.name === name && item.url === endpoint
    );
    if (created) await client.deleteProjectWebhook(target.projectId, created.id);
    throw gitLabServiceError('GitLab returned an invalid webhook creation response.');
  }
  const hookId = hook.data.id;
  try {
    const verified = parseWithServiceError(
      hookSchema,
      await client.getProjectWebhook(target.projectId, hookId),
      'GitLab did not confirm an active webhook with HMAC signing and the requested events. GitLab 19.0 or later with webhook signing enabled is required.'
    );
    if (
      verified.id !== hookId ||
      verified.project_id !== target.projectId ||
      verified.url !== endpoint ||
      disabledEvents.some(key => verified[key] === true)
    ) {
      throw gitLabServiceError(
        'The created GitLab webhook did not match the requested configuration.'
      );
    }
  } catch (error) {
    await client.deleteProjectWebhook(target.projectId, hookId);
    throw error;
  }
  return {
    webhookRegistrationIdentifier: JSON.stringify([url, target.projectId, hookId]),
    webhookRegistrationPayload: {
      ...target,
      hookId,
      senderOrigin: new URL(project.web_url).origin,
      signingToken
    }
  };
};

export const unregisterWebhook = async (auth: GitLabAuth, payload: unknown) => {
  const saved = parseWithServiceError(
    registrationSchema,
    payload,
    'Invalid saved GitLab webhook.'
  );
  const url = authInstance(auth);
  if (saved.instanceUrl !== url) {
    throw gitLabServiceError(
      'The saved GitLab webhook does not match the connected instance.'
    );
  }
  const client = new GitLabClient({ ...auth, instanceUrl: url });
  try {
    await client.deleteProjectWebhook(saved.projectId, saved.hookId);
  } catch (error) {
    if (Number(getGitLabErrorStatus(error)) !== 404) throw error;
    if (await findProjectHook(client, saved.projectId, hook => hook.id === saved.hookId)) {
      throw error;
    }
  }
};
