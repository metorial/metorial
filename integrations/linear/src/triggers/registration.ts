import { randomBytes, randomUUID } from 'node:crypto';
import { ServiceError } from '@lowerdeck/error';
import { getUpstreamErrorStatus, parseWithServiceError, timingSafeStringEqual } from 'slates';
import { z } from 'zod';
import type { LinearClient } from '../lib/client';
import { linearServiceError } from '../lib/errors';

const uuid = z.uuid();
const cursor = z.string().min(1).max(2048);
const MAX_PAGES = 10;
const PAGE_SIZE = 250;
const resources = ['Issue', 'Comment'];
const organization = z.object({ id: uuid });
const team = z.object({ id: uuid, name: z.string().min(1) });
const pageInfo = z.object({ hasNextPage: z.boolean(), endCursor: cursor.nullish() });
const connection = <T extends z.ZodType>(node: T) =>
  z.object({ nodes: z.array(node), pageInfo });
const identitySchema = z.object({ organization });
const listedSchema = identitySchema.extend({ teams: connection(team) });
const tokenSchema = z.object({
  after: cursor,
  page: z.number().int().min(2).max(MAX_PAGES),
  organizationId: uuid
});
const target = z.object({ organizationId: uuid, teamId: uuid });
export const registrationSchema = target.extend({
  webhookId: uuid,
  secret: z.string().regex(/^[a-f0-9]{64}$/)
});
const created = z.object({
  id: uuid,
  enabled: z.literal(true),
  allPublicTeams: z.literal(false),
  secret: z.string(),
  url: z.string(),
  resourceTypes: z.array(z.string()),
  team: z.object({ id: uuid })
});
const deleteResult = z.object({
  webhookDelete: z.object({ success: z.literal(true), entityId: uuid })
});

export const targetId = (value: z.infer<typeof target>) =>
  `${value.organizationId}:${value.teamId}`;

const parse = <T extends z.ZodType>(schema: T, value: unknown, message: string) =>
  parseWithServiceError(schema, value, message);

const denied = (error: unknown) =>
  [403, 404].includes(getUpstreamErrorStatus(error) ?? 0) ||
  (error instanceof ServiceError &&
    /^(FORBIDDEN|UNAUTHORIZED|AUTHENTICATION_ERROR|ENTITY_NOT_FOUND)$/i.test(
      error.data.upstreamCode ?? ''
    ));

export async function listTargets(
  client: LinearClient,
  pageToken: unknown,
  warn: (message: { reason: string; message: string }) => void
) {
  const token =
    pageToken == null
      ? null
      : parse(tokenSchema, pageToken, 'Invalid Linear team page token.');
  let response: unknown;
  try {
    response = await client.query(
      `query WebhookTeams($after: String, $first: Int!) {
        organization { id }
        teams(first: $first, after: $after) { nodes { id name } pageInfo { hasNextPage endCursor } }
        webhooks(first: 1) { nodes { id } }
      }`,
      { after: token?.after, first: PAGE_SIZE }
    );
  } catch (error) {
    if (denied(error)) return { targets: [], nextPageToken: null, isPartial: true };
    throw error;
  }
  const listed = parse(
    listedSchema.extend({ webhooks: z.object({ nodes: z.array(z.object({ id: uuid })) }) }),
    response,
    'Linear returned an invalid team listing.'
  );
  const organizationId = listed.organization.id;
  if (token && token.organizationId !== organizationId)
    throw linearServiceError('The Linear workspace changed during discovery.');
  const unique = new Map(listed.teams.nodes.map(team => [team.id, team]));
  const targets = [...unique.values()].map(team => {
    const payload = { organizationId, teamId: team.id };
    return {
      webhookTargetIdentifier: targetId(payload),
      name: team.name,
      metadata: payload,
      webhookTargetPayload: payload,
      targetOwnership: 'single_user' as const
    };
  });
  const { hasNextPage, endCursor } = listed.teams.pageInfo;
  if (!hasNextPage) return { targets, nextPageToken: null };
  if (!endCursor || endCursor === token?.after)
    throw linearServiceError('Linear returned an invalid or repeated team cursor.');
  const page = token?.page ?? 1;
  if (page === MAX_PAGES) {
    warn({
      reason: 'linear_webhook_discovery_limit',
      message: 'Stopped Linear team discovery at the page limit.'
    });
    return { targets, nextPageToken: null, isPartial: true };
  }
  return { targets, nextPageToken: { after: endCursor, page: page + 1, organizationId } };
}

const deleteHook = async (client: LinearClient, id: string) => {
  const result = parse(
    deleteResult,
    await client.query(
      'mutation DeleteWebhook($id: String!) { webhookDelete(id: $id) { success entityId } }',
      { id }
    ),
    'Linear did not confirm webhook deletion.'
  );
  if (result.webhookDelete.entityId !== id)
    throw linearServiceError('Linear returned a different deleted webhook ID.');
};

export async function registerHook(
  client: LinearClient,
  input: {
    webhookTargetIdentifier: string;
    webhookTargetPayload: unknown;
    webhookUrl: string;
  }
) {
  const selected = parse(target, input.webhookTargetPayload, 'Invalid Linear webhook target.');
  if (input.webhookTargetIdentifier !== targetId(selected))
    throw linearServiceError('The Linear webhook target does not match.');
  const parsedUrl = z.url({ protocol: /^https$/ }).safeParse(input.webhookUrl);
  if (!parsedUrl.success) throw linearServiceError('Linear requires an HTTPS webhook URL.');
  const url = new URL(parsedUrl.data);
  if (url.username || url.password || url.hash) {
    throw linearServiceError(
      'Linear requires an HTTPS webhook URL without credentials or a fragment.'
    );
  }
  const current = parse(
    identitySchema.extend({
      team: team.extend({
        webhooks: z.object({
          nodes: z.array(z.object({ id: uuid, url: z.string().nullish() }))
        })
      })
    }),
    await client.query(
      `query WebhookTeam($id: String!) {
        organization { id }
        team(id: $id) { id name webhooks(first: 250) { nodes { id url } } }
      }`,
      { id: selected.teamId }
    ),
    'Linear did not return the team selected for the webhook.'
  );
  if (
    current.organization.id !== selected.organizationId ||
    current.team.id !== selected.teamId
  ) {
    throw linearServiceError('The Linear workspace or team changed before registration.');
  }
  // A lost create result leaves our hook at this URL, and Linear refuses a second one there.
  for (const hook of current.team.webhooks.nodes) {
    if (hook.url === input.webhookUrl) await deleteHook(client, hook.id);
  }
  const webhookId = randomUUID();
  const secret = randomBytes(32).toString('hex');
  const raw = await client.query(
    `mutation CreateWebhook($input: WebhookCreateInput!) {
      webhookCreate(input: $input) { success webhook { id url enabled allPublicTeams secret team { id } resourceTypes } }
    }`,
    {
      input: {
        id: webhookId,
        teamId: selected.teamId,
        url: input.webhookUrl,
        resourceTypes: resources,
        secret
      }
    }
  );
  const result = z
    .object({ webhookCreate: z.object({ success: z.literal(true), webhook: created }) })
    .safeParse(raw);
  const hook = result.data?.webhookCreate.webhook;
  if (
    !hook ||
    hook.id !== webhookId ||
    hook.team.id !== selected.teamId ||
    hook.url !== input.webhookUrl ||
    !timingSafeStringEqual(secret, hook.secret) ||
    hook.resourceTypes.length !== resources.length ||
    !resources.every(resource => hook.resourceTypes.includes(resource))
  ) {
    // The supplied UUID uniquely identifies our operation even when the response is malformed.
    await deleteHook(client, webhookId);
    throw linearServiceError(
      'Linear returned a webhook that did not match the requested configuration.'
    );
  }
  return {
    webhookRegistrationIdentifier: webhookId,
    webhookRegistrationPayload: { ...selected, webhookId, secret }
  };
}

export async function unregisterHook(client: LinearClient, payload: unknown) {
  const saved = parse(
    registrationSchema,
    payload,
    'Invalid saved Linear webhook registration.'
  );
  const identity = parse(
    identitySchema,
    await client.query('query WebhookWorkspace { organization { id } }'),
    'Linear did not return a workspace ID.'
  );
  if (identity.organization.id !== saved.organizationId)
    throw linearServiceError('The Linear credential belongs to a different workspace.');
  try {
    await deleteHook(client, saved.webhookId);
  } catch (error) {
    // A team-scoped, authorized listing is required; a lookup 404 is ambiguous.
    const schema = z.object({
      team: z.object({ id: uuid, webhooks: connection(z.object({ id: uuid })) })
    });
    const cursors = new Set<string>();
    let after: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const { team } = parse(
        schema,
        await client.query(
          `query TeamWebhooks($id: String!, $first: Int!, $after: String) {
          team(id: $id) { id webhooks(first: $first, after: $after, includeArchived: true) {
            nodes { id } pageInfo { hasNextPage endCursor }
          } }
        }`,
          { id: saved.teamId, first: PAGE_SIZE, after }
        ),
        'Linear did not return an authorized team webhook listing.'
      );
      if (
        team.id !== saved.teamId ||
        team.webhooks.nodes.some(hook => hook.id === saved.webhookId)
      )
        throw error;
      if (!team.webhooks.pageInfo.hasNextPage) return;
      after = team.webhooks.pageInfo.endCursor ?? undefined;
      if (!after || cursors.has(after)) throw error;
      cursors.add(after);
    }
    throw error;
  }
}
