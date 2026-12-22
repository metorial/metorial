import { randomBytes } from 'node:crypto';
import {
  getUpstreamErrorStatus,
  parseWithServiceError,
  type SlateWebhookTarget
} from 'slates';
import { z } from 'zod';
import { SanityClient } from '../lib/client';
import { invalid, malformed, nativeHook, opaqueId, projectId } from '../lib/schemas';
import { operations, projection } from './event-schemas';

const apiVersion = '2025-02-19';
const target = z.object({ projectId });
const hookId = opaqueId.refine(value => value !== '.' && value !== '..');
export const registration = target.extend({
  hookId,
  secret: z.string().regex(/^[a-f0-9]{64}$/)
});
const hookIdentity = z.object({
  id: hookId,
  name: z.string(),
  projectId,
  url: z.string(),
  deletedAt: z.string().nullish()
});
const ruleSchema = z.object({
  on: z.array(z.enum(operations)),
  projection: z.string(),
  filter: z.string().nullish()
});
const httpsUrl = z.url({ protocol: /^https$/ }).refine(value => {
  const url = new URL(value);
  return !url.username && !url.password && !url.hash;
});
const clientFor = (token: string, id?: string) =>
  new SanityClient({ token, projectId: id, apiVersion });

export const listTargets = async (
  token: string,
  pageToken: unknown,
  warn: (reason: string) => void
) => {
  if (pageToken !== null) throw invalid('Invalid Sanity discovery page token.');
  const projects = await clientFor(token).listProjects({
    includeMembers: false,
    includeFeatures: false
  });
  const unique = [...new Map(projects.map(project => [project.id, project])).values()].sort(
    (a, b) => a.id.localeCompare(b.id)
  );
  const targets: SlateWebhookTarget[] = [];
  for (const project of unique.slice(0, 25)) {
    try {
      await clientFor(token, project.id).listWebhooks();
    } catch (error) {
      // The hook API documents 401 for a missing project-specific grant.
      if ([401, 403, 404].includes(getUpstreamErrorStatus(error) ?? 0)) continue;
      throw error;
    }
    const scope = { projectId: project.id };
    targets.push({
      webhookTargetIdentifier: project.id,
      name: project.displayName || project.id,
      metadata: scope,
      webhookTargetPayload: scope,
      targetOwnership: 'single_user'
    });
  }
  const capped = unique.length > 25;
  if (capped) warn('sanity_webhook_discovery_capped');
  return { targets, nextPageToken: null, ...(capped ? { isPartial: true } : {}) };
};

const removeHook = async (client: SanityClient, id: string) => {
  try {
    await client.deleteWebhook(id);
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;
    if ((await client.listWebhooks()).some(hook => hook.id === id && !hook.deletedAt))
      throw error;
  }
};

export const register = async (
  token: string,
  input: {
    webhookTargetPayload: unknown;
    webhookTargetIdentifier: string;
    webhookUrl: string;
  },
  warn: (reason: string) => void
) => {
  const scope = parseWithServiceError(
    target,
    input.webhookTargetPayload,
    'Invalid Sanity webhook target.'
  );
  const url = parseWithServiceError(
    httpsUrl,
    input.webhookUrl,
    'Provide a public HTTPS webhook URL.'
  );
  if (scope.projectId !== input.webhookTargetIdentifier)
    throw invalid('The Sanity project does not match the webhook target.');
  const client = clientFor(token, scope.projectId);
  if ((await client.getProject()).id !== scope.projectId) throw malformed();
  const name = `Document events ${randomBytes(12).toString('hex')}`;
  const secret = randomBytes(32).toString('hex');
  const body = {
    type: 'document',
    name,
    url,
    dataset: '*',
    rule: { on: operations, projection },
    apiVersion: `v${apiVersion}`,
    httpMethod: 'POST',
    includeDrafts: false,
    includeAllVersions: false,
    isDisabledByUser: false,
    secret
  };
  const ownedId = (value: unknown) => {
    const result = hookIdentity.safeParse(value);
    if (
      result.success &&
      result.data.name === name &&
      result.data.projectId === scope.projectId &&
      result.data.url === url &&
      result.data.deletedAt == null
    )
      return result.data.id;
  };
  let createdId: string | undefined;
  try {
    const receipt = await client.createWebhookReceipt(body);
    createdId = ownedId(receipt);
    const created = nativeHook.safeParse(receipt);
    if (!createdId || !created.success) throw malformed();
    const read = await client.getWebhook(createdId);
    const configuredRule = ruleSchema.safeParse(read.rule);
    // Omission is not evidence that the secret was configured; null means signing is off.
    const reportedSecret = read.secret === undefined ? created.data.secret : read.secret;
    if (
      ownedId(read) !== createdId ||
      read.type !== body.type ||
      read.dataset !== body.dataset ||
      read.httpMethod !== body.httpMethod ||
      ![apiVersion, body.apiVersion].includes(read.apiVersion ?? '') ||
      read.includeDrafts === true ||
      read.includeAllVersions === true ||
      read.isDisabledByUser ||
      read.isDisabled ||
      (reportedSecret !== undefined && reportedSecret !== secret) ||
      !configuredRule.success ||
      configuredRule.data.filter ||
      configuredRule.data.projection !== projection ||
      configuredRule.data.on.length !== operations.length ||
      new Set(configuredRule.data.on).size !== operations.length
    )
      throw malformed();
    return {
      webhookRegistrationIdentifier: createdId,
      webhookRegistrationPayload: { ...scope, hookId: createdId, secret }
    };
  } catch (error) {
    try {
      if (!createdId) {
        // A failed create may have committed. Match this attempt's nonce and exact target.
        const hooks = await client.listWebhooks();
        const candidates = hooks.map(ownedId).filter(id => id !== undefined);
        const [candidate] = candidates;
        if (
          candidate &&
          candidates.length === 1 &&
          hooks.filter(hook => hook.id === candidate).length === 1
        )
          createdId = candidate;
      }
      if (createdId) await removeHook(client, createdId);
    } catch {
      warn('sanity_webhook_register_rollback_failed');
    }
    throw error;
  }
};

export const unregister = async (token: string, payload: unknown) => {
  const saved = parseWithServiceError(
    registration,
    payload,
    'Invalid saved Sanity webhook registration.'
  );
  const client = clientFor(token, saved.projectId);
  if ((await client.getProject()).id !== saved.projectId) throw malformed();
  await removeHook(client, saved.hookId);
};
