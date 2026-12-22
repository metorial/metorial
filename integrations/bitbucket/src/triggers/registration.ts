import { randomBytes } from 'node:crypto';
import {
  getUpstreamErrorStatus,
  parseWithServiceError,
  type SlateWebhookTarget
} from '@slates/provider';
import { z } from 'zod';
import { Client } from '../lib/client';
import { bitbucketServiceError } from '../lib/errors';
import {
  bitbucketUuid,
  eventNames,
  providerUuid,
  repositorySchema,
  workspaceSchema
} from './event-schemas';

const targetSchema = z.object({
  workspace: workspaceSchema,
  repositoryId: bitbucketUuid
});
export const registrationSchema = targetSchema.extend({
  hookId: bitbucketUuid,
  signingSecret: z.string().regex(/^[a-f0-9]{64}$/)
});
type Target = z.infer<typeof targetSchema>;
type Connection = { auth: { token: string }; config: { workspace: string } };
type Log = { warn: (message: object) => void };
const MAX_PAGES = 10;
const pageUrl = z.string().url().max(4096);
const tokenSchema = z.strictObject({
  workspace: workspaceSchema,
  page: z.number().int().min(2).max(MAX_PAGES),
  next: pageUrl
});
const permissionsPage = z.object({
  values: z.array(z.object({ permission: z.string(), repository: repositorySchema })).max(100),
  next: pageUrl.nullish()
});
const hookIdentity = z.object({ uuid: bitbucketUuid });
const listedHook = hookIdentity.extend({ description: z.string().optional() });
const hookPage = z.object({ values: z.array(listedHook).max(100), next: pageUrl.nullish() });
const createdHook = hookIdentity.extend({
  url: z.string().url(),
  active: z.literal(true),
  subject_type: z.literal('repository').optional(),
  secret_set: z.literal(true),
  skip_cert_verification: z.literal(false).optional(),
  events: z.array(z.string())
});

const targetIdentifier = (target: Target) =>
  JSON.stringify([target.workspace, target.repositoryId]);
const inWorkspace = (fullName: string, workspace: string) =>
  fullName.split('/')[0]?.toLowerCase() === workspace;

const connection = (ctx: Connection) => {
  let workspace = parseWithServiceError(
    workspaceSchema,
    ctx.config.workspace,
    'Configure a valid Bitbucket workspace slug.'
  ).toLowerCase();
  return { workspace, client: new Client({ token: ctx.auth.token, workspace }) };
};

export const listTargets = async (
  ctx: Connection & Log & { input: { pageToken: unknown } }
) => {
  let { workspace, client } = connection(ctx);
  let token =
    ctx.input.pageToken == null
      ? null
      : parseWithServiceError(
          tokenSchema,
          ctx.input.pageToken,
          'Invalid Bitbucket discovery page token.'
        );
  if (token && token.workspace !== workspace) {
    throw bitbucketServiceError(
      'The Bitbucket discovery page token belongs to another workspace.'
    );
  }
  // Effective repository permissions let discovery skip non-admins without probing each target.
  let result = parseWithServiceError(
    permissionsPage,
    await client.listWebhookRepositoryPermissions(token?.next ?? null),
    'Bitbucket returned invalid repository permissions.'
  );
  let targets = new Map<string, SlateWebhookTarget>();
  for (let entry of result.values) {
    let repo = entry.repository;
    if (entry.permission !== 'admin' || !inWorkspace(repo.full_name, workspace)) continue;
    let target = { workspace, repositoryId: repo.uuid };
    let identifier = targetIdentifier(target);
    targets.set(identifier, {
      webhookTargetIdentifier: identifier,
      name: repo.full_name,
      metadata: target,
      webhookTargetPayload: target,
      // Admin role does not prove event scopes on the credential. Require each
      // connection to pass Bitbucket's create-time scope check.
      targetOwnership: 'single_user'
    });
  }
  if (result.next && result.next === token?.next) {
    throw bitbucketServiceError('Bitbucket returned a repeated repository permissions page.');
  }
  let page = token?.page ?? 1;
  let isPartial = Boolean(result.next && page >= MAX_PAGES);
  if (isPartial)
    ctx.warn({
      reason: 'bitbucket_webhook_discovery_page_limit',
      message: 'Stopped Bitbucket repository discovery at the page limit.'
    });
  return {
    targets: [...targets.values()],
    nextPageToken:
      result.next && !isPartial ? { workspace, page: page + 1, next: result.next } : null,
    isPartial
  };
};

const resolveTarget = async (client: Client, workspace: string, target: Target) => {
  if (target.workspace !== workspace)
    throw bitbucketServiceError('The webhook belongs to another Bitbucket workspace.');
  let repo = parseWithServiceError(
    repositorySchema,
    await client.getRepository(providerUuid(target.repositoryId)),
    'Bitbucket returned an invalid repository identity.'
  );
  if (repo.uuid !== target.repositoryId || !inWorkspace(repo.full_name, workspace)) {
    throw bitbucketServiceError(
      'The Bitbucket repository no longer matches the webhook target.'
    );
  }
  return repo.full_name;
};

const findHook = async (
  client: Client,
  repoFullName: string,
  matches: (hook: z.infer<typeof listedHook>) => boolean
) => {
  let seen = new Set<string>();
  let next: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    let result: z.infer<typeof hookPage> = parseWithServiceError(
      hookPage,
      await client.listRepositoryWebhookPage(repoFullName, next),
      'Bitbucket returned an invalid webhook list during cleanup.'
    );
    let hook = result.values.find(matches);
    if (hook) return hook.uuid;
    if (!result.next) return null;
    if (seen.has(result.next)) {
      throw bitbucketServiceError(
        'Bitbucket returned a repeated webhook list page during cleanup.'
      );
    }
    seen.add(result.next);
    next = result.next;
  }
  throw bitbucketServiceError(
    'Could not verify the Bitbucket webhook within the cleanup page limit.'
  );
};

const deleteWebhook = async (
  client: Client,
  target: Target,
  repoFullName: string,
  hookId: string
) => {
  try {
    await client.deleteWebhook(providerUuid(target.repositoryId), providerUuid(hookId));
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;

    // A masked 404 does not prove deletion. Prove absence using the authorized list.
    if (await findHook(client, repoFullName, hook => hook.uuid === hookId)) throw error;
  }
};

const locationHookId = (location: string | undefined, target: Target, repo: string) => {
  if (!location || !URL.canParse(location, 'https://api.bitbucket.org')) return undefined;
  let url = new URL(location, 'https://api.bitbucket.org');
  if (url.origin !== 'https://api.bitbucket.org' || url.username || url.password)
    return undefined;
  try {
    let parts = decodeURIComponent(url.pathname).split('/');
    if (
      parts.length !== 7 ||
      parts[1] !== '2.0' ||
      parts[2] !== 'repositories' ||
      parts[3]?.toLowerCase() !== target.workspace ||
      parts[5] !== 'hooks'
    )
      return undefined;
    let repository = bitbucketUuid.safeParse(parts[4]);
    if (
      repository.success
        ? repository.data !== target.repositoryId
        : `${parts[3]}/${parts[4]}` !== repo
    ) {
      return undefined;
    }
    let hook = bitbucketUuid.safeParse(parts[6]);
    return hook.success ? hook.data : undefined;
  } catch {
    return undefined;
  }
};

export const register = async (
  ctx: Connection &
    Log & {
      input: {
        webhookTargetPayload: unknown;
        webhookTargetIdentifier: string;
        webhookUrl: string;
      };
    }
) => {
  let { workspace, client } = connection(ctx);
  let target = parseWithServiceError(
    targetSchema,
    ctx.input.webhookTargetPayload,
    'Invalid Bitbucket webhook target.'
  );
  if (targetIdentifier(target) !== ctx.input.webhookTargetIdentifier)
    throw bitbucketServiceError('Invalid Bitbucket webhook target identifier.');
  let webhookUrl = URL.canParse(ctx.input.webhookUrl) ? new URL(ctx.input.webhookUrl) : null;
  if (
    !webhookUrl ||
    webhookUrl.protocol !== 'https:' ||
    webhookUrl.username ||
    webhookUrl.password ||
    webhookUrl.hash
  ) {
    throw bitbucketServiceError(
      'Bitbucket webhooks require an HTTPS URL without credentials or a fragment.'
    );
  }
  let repo = await resolveTarget(client, workspace, target);
  let signingSecret = randomBytes(32).toString('hex');
  // This non-secret marker identifies this attempt if both response IDs are missing.
  let description = `Repository event notifications (${randomBytes(12).toString('hex')})`;
  let created = await client.createRepositoryWebhook(providerUuid(target.repositoryId), {
    url: webhookUrl.href,
    active: true,
    description,
    secret: signingSecret,
    events: [...eventNames]
  });
  let hook = createdHook.safeParse(created.data);
  if (
    !hook.success ||
    new URL(hook.data.url).href !== webhookUrl.href ||
    hook.data.events.length !== eventNames.length ||
    !eventNames.every(event => hook.data.events.includes(event))
  ) {
    let identity = hookIdentity.safeParse(created.data);
    let hookId = identity.success
      ? identity.data.uuid
      : (locationHookId(created.location, target, repo) ??
        (await findHook(client, repo, hook => hook.description === description)));
    if (hookId) await deleteWebhook(client, target, repo, hookId);
    else
      ctx.warn({
        reason: 'bitbucket_webhook_created_id_missing',
        message: 'Bitbucket did not identify the new webhook for cleanup.'
      });
    throw bitbucketServiceError(
      'Bitbucket did not confirm the requested webhook configuration.'
    );
  }
  return {
    webhookRegistrationIdentifier: hook.data.uuid,
    webhookRegistrationPayload: { ...target, hookId: hook.data.uuid, signingSecret }
  };
};

export const unregister = async (
  ctx: Connection & { input: { webhookRegistrationPayload: unknown } }
) => {
  let saved = parseWithServiceError(
    registrationSchema,
    ctx.input.webhookRegistrationPayload,
    'Invalid saved Bitbucket webhook registration.'
  );
  let { workspace, client } = connection(ctx);
  let repo = await resolveTarget(client, workspace, saved);
  await deleteWebhook(client, saved, repo, saved.hookId);
};
