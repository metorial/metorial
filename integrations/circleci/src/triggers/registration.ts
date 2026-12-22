import { randomBytes, randomUUID } from 'node:crypto';
import {
  assertNewPageToken,
  getUpstreamErrorStatus,
  parseWithServiceError,
  type SlateWebhookTarget
} from 'slates';
import { z } from 'zod';
import type { Client } from '../lib/client';
import { circleCiValidationError } from '../lib/validation';

export const circleCiEventTypes = ['workflow-completed', 'job-completed'] as const;
const pageSize = 50;
export const maxDiscoveryPages = 40;
const uuid = z.uuid();
const cursor = z.string().min(1).max(2048);
const paging = z.object({ next: cursor.nullish() }).nullish();
const organizationPage = z.object({
  data: z.array(z.object({ id: uuid })).max(pageSize),
  page: paging
});
const project = z.object({
  id: uuid,
  attributes: z.object({ name: z.string().min(1) }),
  references: z.object({
    org: z.object({ id: uuid, attributes: z.object({ name: z.string().min(1) }) })
  })
});
const projectPage = z.object({ data: z.array(project).max(pageSize), page: paging });
const pageToken = z
  .object({
    pages: z
      .number()
      .int()
      .min(1)
      .max(maxDiscoveryPages - 1),
    orgCursor: cursor.nullable(),
    pendingOrgIds: z.array(uuid).max(pageSize),
    previousProjectCursors: z.array(cursor).max(maxDiscoveryPages - 1)
  })
  .refine(
    value =>
      value.pendingOrgIds.length > 0 ||
      (value.orgCursor !== null && value.previousProjectCursors.length === 0)
  );

const target = z.object({ orgId: uuid, projectId: uuid });
export const registration = target.extend({
  hookId: uuid,
  signingSecret: z.string().regex(/^[a-f0-9]{64}$/)
});
const hookId = z.object({ id: uuid });
const hookIdentity = hookId.extend({
  scope: z.object({ id: uuid, type: z.literal('project') })
});
const namedHook = hookIdentity.extend({ name: z.string(), url: z.string() });
const hook = namedHook.extend({
  verify_tls: z.literal(true),
  is_enabled: z.literal(true),
  events: z.array(z.string())
});
const hookList = z.object({
  items: z.array(namedHook),
  next_page_token: z.string().max(2048).nullish()
});

const parse = <T>(schema: z.ZodType<T>, value: unknown, message: string): T =>
  parseWithServiceError(schema, value, message);
const permissionDenied = (error: unknown) => {
  const status = getUpstreamErrorStatus(error);
  return status === 403 || status === 404;
};

export const listTargets = async (client: Client, input: unknown, onLimit: () => void) => {
  const saved =
    input === null
      ? { pages: 0, orgCursor: null, pendingOrgIds: [], previousProjectCursors: [] }
      : parse(pageToken, input, 'The CircleCI discovery cursor is invalid.');
  const next = { ...saved, pages: saved.pages + 1 };
  const targets: SlateWebhookTarget[] = [];
  const [orgId, ...remaining] = saved.pendingOrgIds;

  if (!orgId) {
    const orgs = parse(
      organizationPage,
      await client.listManageableOrganizations(saved.orgCursor ?? undefined),
      'CircleCI returned an invalid organization list.'
    );
    next.pendingOrgIds = [...new Set(orgs.data.map(org => org.id))];
    next.orgCursor = orgs.page?.next ?? null;
    if (next.orgCursor !== null && next.orgCursor === saved.orgCursor) {
      throw circleCiValidationError('CircleCI repeated its organization cursor.');
    }
  } else {
    const previous = saved.previousProjectCursors;
    const projectCursor = previous.at(-1);
    const result = await client.listOrganizationProjects(orgId, projectCursor).catch(error => {
      if (permissionDenied(error)) return null;
      throw error;
    });
    const projects =
      result === null
        ? null
        : parse(projectPage, result, 'CircleCI returned an invalid project list.');
    const ids = new Set<string>();
    for (const item of projects?.data ?? []) {
      if (item.references.org.id !== orgId) {
        throw circleCiValidationError(
          'CircleCI returned a project from a different organization.'
        );
      }
      if (ids.has(item.id)) continue;
      ids.add(item.id);
      targets.push({
        webhookTargetIdentifier: item.id,
        targetOwnership: 'multi_user',
        name: `${item.references.org.attributes.name} / ${item.attributes.name}`,
        metadata: { orgId, projectId: item.id },
        webhookTargetPayload: { orgId, projectId: item.id }
      });
    }
    const more = projects?.page?.next;
    assertNewPageToken(new Set(previous), more, () =>
      circleCiValidationError('CircleCI repeated its project cursor.')
    );
    next.pendingOrgIds = more ? saved.pendingOrgIds : remaining;
    next.previousProjectCursors = more ? [...previous, more] : [];
  }
  const hasMore = next.pendingOrgIds.length > 0 || next.orgCursor !== null;
  if (hasMore && next.pages >= maxDiscoveryPages) {
    onLimit();
    return { targets, nextPageToken: null, isPartial: true };
  }
  return { targets, nextPageToken: hasMore ? next : null };
};

const confirmProject = async (client: Client, saved: z.infer<typeof target>) => {
  const result = parse(
    z.object({ data: project }),
    await client.getProjectById(saved.projectId),
    'CircleCI returned invalid project details.'
  );
  if (result.data.id !== saved.projectId || result.data.references.org.id !== saved.orgId) {
    throw circleCiValidationError(
      'The CircleCI project no longer matches the saved organization.'
    );
  }
};

export const register = async (
  client: Client,
  input: {
    webhookTargetIdentifier: string;
    webhookTargetPayload: unknown;
    webhookUrl: string;
  },
  onUnconfirmedCleanup: (attempt: { attemptName: string; projectId: string }) => void
) => {
  const saved = parse(
    target,
    input.webhookTargetPayload,
    'The CircleCI webhook target is invalid.'
  );
  if (input.webhookTargetIdentifier !== saved.projectId) {
    throw circleCiValidationError(
      'The CircleCI webhook target identifier does not match the project.'
    );
  }
  const url = URL.canParse(input.webhookUrl) ? new URL(input.webhookUrl) : null;
  if (url?.protocol !== 'https:' || url.username || url.password || url.hash) {
    throw circleCiValidationError(
      'CircleCI requires an HTTPS callback URL without credentials or a fragment.'
    );
  }
  await confirmProject(client, saved);
  const signingSecret = randomBytes(32).toString('hex');
  const name = `Workflow and job events (${randomUUID()})`;
  const rollback = async () => {
    try {
      // Only a unique name and URL match in the checked project proves ownership.
      const hooks = await listProjectHooks(client, saved.projectId);
      const matches = hooks.filter(
        item => item.name === name && item.url === input.webhookUrl
      );
      const [match] = matches;
      if (
        match &&
        matches.length === 1 &&
        hooks.filter(item => item.id === match.id).length === 1
      ) {
        await removeHook(client, saved.projectId, match.id);
        return;
      }
    } catch {
      // Recovery is best effort; retain the failure that caused registration to fail.
    }
    // An absent match after an ambiguous create does not prove that no hook was saved.
    onUnconfirmedCleanup({ attemptName: name, projectId: saved.projectId });
  };
  let created: unknown;
  try {
    created = await client.createWebhook({
      name,
      url: input.webhookUrl,
      events: [...circleCiEventTypes],
      signingSecret,
      verifyTls: true,
      scope: { id: saved.projectId, type: 'project' }
    });
  } catch (error) {
    const status = getUpstreamErrorStatus(error);
    if (status === undefined || status === 408 || status >= 500) await rollback();
    throw error;
  }
  try {
    const identity = hookId.safeParse(created);
    if (!identity.success) {
      throw circleCiValidationError('CircleCI did not return an ID for the new webhook.');
    }
    const { id } = identity.data;
    const matches = (value: unknown) => {
      const result = hook.safeParse(value);
      if (!result.success) return false;
      const data = result.data;
      return (
        data.id === id &&
        data.name === name &&
        data.scope.id === saved.projectId &&
        data.url === input.webhookUrl &&
        data.events.length === circleCiEventTypes.length &&
        circleCiEventTypes.every(type => data.events.includes(type))
      );
    };
    if (!matches(created) || !matches(await client.getWebhook(id))) {
      throw circleCiValidationError(
        'CircleCI did not save the requested webhook configuration.'
      );
    }
    return {
      webhookRegistrationIdentifier: id,
      webhookRegistrationPayload: { ...saved, hookId: id, signingSecret }
    };
  } catch (error) {
    await rollback();
    throw error;
  }
};

const listProjectHooks = async (client: Client, projectId: string) => {
  const hooks: z.infer<typeof namedHook>[] = [];
  const cursors = new Set<string>();
  const incomplete = () =>
    circleCiValidationError('CircleCI could not confirm the project webhook list.');
  let token: string | undefined;
  for (let page = 0; page < 10; page++) {
    const result = parse(
      hookList,
      await client.listWebhooks(projectId, 'project', token),
      'CircleCI returned an invalid project webhook list.'
    );
    if (result.items.some(item => item.scope.id !== projectId)) throw incomplete();
    hooks.push(...result.items);
    if (!result.next_page_token) return hooks;
    assertNewPageToken(cursors, result.next_page_token, incomplete);
    token = result.next_page_token;
  }
  throw incomplete();
};

const removeHook = async (client: Client, projectId: string, id: string) => {
  try {
    await client.deleteWebhook(id);
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;
    if ((await listProjectHooks(client, projectId)).some(item => item.id === id)) throw error;
  }
};

export const unregister = async (client: Client, input: unknown) => {
  const saved = parse(
    registration,
    input,
    'The saved CircleCI webhook registration is invalid.'
  );
  await confirmProject(client, saved);
  const existing = await client.getWebhook(saved.hookId).catch(error => {
    if (getUpstreamErrorStatus(error) === 404) return null;
    throw error;
  });
  if (existing !== null) {
    const result = parse(
      hookIdentity,
      existing,
      'CircleCI returned invalid webhook details during removal.'
    );
    if (result.id !== saved.hookId || result.scope.id !== saved.projectId) {
      throw circleCiValidationError(
        'The CircleCI webhook no longer matches the saved project.'
      );
    }
  }
  await removeHook(client, saved.projectId, saved.hookId);
};
