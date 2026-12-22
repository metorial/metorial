import { createApiServiceError, getUpstreamErrorStatus, parseWithServiceError } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import {
  hookIdSchema,
  identifier,
  regionSchema,
  registrationSchema,
  targetSchema
} from './event-schemas';

const DISCOVERY_PAGES = 10;
const CLEANUP_PAGES = 10;
const EVENT = 'event.created';
const cursorSchema = z.string().regex(/^-?\d{1,20}:\d{1,20}:[01]$/);
const projectSchema = z.object({
  id: identifier,
  slug: z.string().min(1),
  name: z.string(),
  hasAccess: z.boolean(),
  features: z.array(z.string()),
  access: z.array(z.string())
});
const configSchema = z.object({
  organizationSlug: z.string().regex(/^[A-Za-z0-9_-]+$/),
  region: regionSchema
});
const credentialsSchema = z.object({
  auth: z.object({ scopes: z.array(z.string()) }).nullable(),
  user: z.object({ id: identifier, kind: z.string().optional() }).nullable()
});
const pageTokenSchema = z.object({
  organizationId: identifier,
  region: regionSchema,
  cursors: z
    .array(cursorSchema)
    .min(1)
    .max(DISCOVERY_PAGES - 1)
});
const createdSchema = z.object({
  id: hookIdSchema,
  status: z.literal('active'),
  url: z.string(),
  events: z.tuple([z.literal(EVENT)]),
  secret: registrationSchema.shape.signingSecret
});
type Target = z.infer<typeof targetSchema>;
type Hook = z.infer<typeof registrationSchema>;
type Connection = { config: unknown; auth: { token: string } };
type Warn = (entry: object) => void;

const targetId = (target: Target) =>
  JSON.stringify([target.region, target.organizationId, target.projectId]);
const invalid = (message: string, reason: string) =>
  createApiServiceError(message, { reason });
const mayManageHooks = (project: z.infer<typeof projectSchema>) =>
  project.hasAccess &&
  project.features.includes('servicehooks') &&
  project.access.includes('project:admin');

const canRegister = async (client: Client) => {
  const { auth, user } = parseWithServiceError(
    credentialsSchema,
    await client.getCurrentCredentials(),
    'Sentry did not return credential scopes.',
    { reason: 'sentry_service_hook_credentials_invalid' }
  );
  // The token's scopes are separate from the user's project role. A write-only
  // token could create a hook but could not remove it.
  return Boolean(
    user && (!user.kind || user.kind === 'user') && auth?.scopes.includes('project:admin')
  );
};

const organization = async (ctx: Connection) => {
  const { organizationSlug, region } = parseWithServiceError(
    configSchema,
    ctx.config,
    'Configure a valid Sentry organization slug and region.',
    { reason: 'sentry_service_hook_config_invalid' }
  );
  const client = new Client({ token: ctx.auth.token, organizationSlug, region });
  const { id: organizationId } = parseWithServiceError(
    z.object({ id: identifier }),
    await client.getOrganization(),
    'Sentry did not return an organization ID.',
    { reason: 'sentry_service_hook_organization_invalid' }
  );
  return { client, region, organizationId };
};

// Sentry's Link header supplies the next cursor. Never follow the response URL
// or forward credentials to a host selected by pagination.
const nextCursor = (link: string | undefined, previous: string[]) => {
  if (!link) return undefined;
  const next = link.split(/,\s*(?=<)/).find(part => /;\s*rel="next"(?:\s*;|$)/.test(part));
  if (next && /;\s*results="false"(?:\s*;|$)/.test(next)) return undefined;
  const url = next?.match(/^<([^>]+)>/)?.[1];
  const cursor =
    next?.match(/;\s*cursor="([^"]+)"/)?.[1] ??
    (url && URL.canParse(url) ? new URL(url).searchParams.get('cursor') : undefined);
  if (
    !next ||
    !/;\s*results="true"(?:\s*;|$)/.test(next) ||
    !cursor ||
    !cursorSchema.safeParse(cursor).success ||
    previous.includes(cursor)
  ) {
    throw invalid(
      'Sentry returned an invalid service hook pagination cursor.',
      'sentry_service_hook_cursor_invalid'
    );
  }
  return cursor;
};

const assertConnection = (
  target: Pick<Target, 'region' | 'organizationId'>,
  current: Pick<Target, 'region' | 'organizationId'>
) => {
  if (target.region !== current.region || target.organizationId !== current.organizationId) {
    throw invalid(
      'This service hook belongs to another Sentry organization or region.',
      'sentry_service_hook_organization_mismatch'
    );
  }
};

const removeHook = async (
  client: Client,
  { organizationId, projectId, hookId }: Pick<Hook, 'organizationId' | 'projectId' | 'hookId'>
) => {
  try {
    await client.deleteServiceHook(organizationId, projectId, hookId);
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;
    const cursors: string[] = [];
    for (let page = 0; page < CLEANUP_PAGES; page += 1) {
      const { data, link } = await client.listServiceHooks(
        organizationId,
        projectId,
        cursors.at(-1)
      );
      const hooks = parseWithServiceError(
        z.array(z.object({ id: hookIdSchema })),
        data,
        'Sentry returned an invalid service hook list.',
        { reason: 'sentry_service_hook_list_invalid' }
      );
      if (hooks.some(hook => hook.id === hookId)) throw error;
      const cursor = nextCursor(link, cursors);
      if (!cursor) return;
      cursors.push(cursor);
    }
    // A project or hook can be hidden from the current credential. Do not
    // assume disappearance unless the authorized listing was exhausted.
    throw error;
  }
};

export const autoRegistration = {
  webhookTargetList: async (
    ctx: Connection & { warn: Warn; input: { pageToken: unknown } }
  ) => {
    const page =
      ctx.input.pageToken == null
        ? undefined
        : parseWithServiceError(
            pageTokenSchema,
            ctx.input.pageToken,
            'Invalid Sentry project discovery page token.',
            { reason: 'sentry_service_hook_discovery_token_invalid' }
          );
    const { client, organizationId, region } = await organization(ctx);
    if (page) assertConnection(page, { organizationId, region });
    if (!(await canRegister(client))) {
      ctx.warn({
        reason: 'sentry_service_hook_permissions_missing',
        message:
          'Project service hooks require a user-backed credential with project:admin access.'
      });
      return { targets: [], nextPageToken: null };
    }
    const cursors = page?.cursors ?? [];
    const { data, link } = await client.listServiceHookProjects(cursors.at(-1));
    const projects = parseWithServiceError(
      z.array(projectSchema),
      data,
      'Sentry returned an invalid project list.',
      { reason: 'sentry_service_hook_projects_invalid' }
    );
    const targets = new Map<
      string,
      {
        webhookTargetIdentifier: string;
        name: string;
        metadata: { projectSlug: string };
        webhookTargetPayload: Target;
        targetOwnership: 'multi_user';
      }
    >();
    for (const project of projects) {
      if (!mayManageHooks(project)) continue;
      const payload = { region, organizationId, projectId: project.id };
      const key = targetId(payload);
      targets.set(key, {
        webhookTargetIdentifier: key,
        name: project.name || project.slug,
        metadata: { projectSlug: project.slug },
        webhookTargetPayload: payload,
        targetOwnership: 'multi_user'
      });
    }
    const next = nextCursor(link, cursors);
    const atLimit = Boolean(next && cursors.length + 1 >= DISCOVERY_PAGES);
    if (atLimit) {
      ctx.warn({
        reason: 'sentry_service_hook_discovery_limit',
        message: 'Stopped after ten pages of Sentry projects.'
      });
    }
    return {
      targets: [...targets.values()],
      nextPageToken:
        next && !atLimit ? { organizationId, region, cursors: [...cursors, next] } : null,
      ...(atLimit ? { isPartial: true } : {})
    };
  },

  webhookRegister: async (
    ctx: Connection & {
      input: {
        webhookTargetIdentifier: string;
        webhookTargetPayload: unknown;
        webhookUrl: string;
      };
    }
  ) => {
    const target = parseWithServiceError(
      targetSchema,
      ctx.input.webhookTargetPayload,
      'Invalid Sentry project registration target.',
      { reason: 'sentry_service_hook_target_invalid' }
    );
    if (targetId(target) !== ctx.input.webhookTargetIdentifier) {
      throw invalid(
        'The Sentry project registration target has changed.',
        'sentry_service_hook_target_mismatch'
      );
    }
    const url = URL.canParse(ctx.input.webhookUrl) ? new URL(ctx.input.webhookUrl) : undefined;
    if (!url || url.protocol !== 'https:' || url.username || url.password || url.hash) {
      throw invalid(
        'Sentry service hooks require an HTTPS destination URL without credentials or a fragment.',
        'sentry_service_hook_url_invalid'
      );
    }
    const { client, organizationId, region } = await organization(ctx);
    assertConnection(target, { organizationId, region });
    if (!(await canRegister(client))) {
      throw invalid(
        'Project service hooks require a user-backed credential with project:admin access.',
        'sentry_service_hook_permissions_missing'
      );
    }
    const project = parseWithServiceError(
      projectSchema,
      await client.getProject(target.projectId),
      'Sentry did not return the selected project.',
      { reason: 'sentry_service_hook_project_invalid' }
    );
    if (project.id !== target.projectId || !mayManageHooks(project)) {
      throw invalid(
        'The selected Sentry project no longer supports service hooks for this connection.',
        'sentry_service_hook_target_mismatch'
      );
    }
    const response = await client.createServiceHook(
      organizationId,
      target.projectId,
      url.href,
      [EVENT]
    );
    const created = createdSchema.safeParse(response);
    if (!created.success || created.data.url !== url.href) {
      const removable = z.object({ id: hookIdSchema }).safeParse(response);
      if (removable.success)
        await removeHook(client, { ...target, hookId: removable.data.id });
      throw invalid(
        'Sentry did not confirm the requested service hook configuration.',
        'sentry_service_hook_create_mismatch'
      );
    }
    const { id, secret } = created.data;
    return {
      webhookRegistrationIdentifier: id,
      webhookRegistrationPayload: { ...target, hookId: id, signingSecret: secret }
    };
  },

  webhookUnregister: async (
    ctx: Connection & { input: { webhookRegistrationPayload: unknown } }
  ) => {
    const saved = parseWithServiceError(
      registrationSchema,
      ctx.input.webhookRegistrationPayload,
      'Invalid saved Sentry service hook registration.',
      { reason: 'sentry_service_hook_registration_invalid' }
    );
    const current = await organization(ctx);
    assertConnection(saved, current);
    await removeHook(current.client, saved);
  }
};
