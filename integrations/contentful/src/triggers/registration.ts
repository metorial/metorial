import { randomBytes } from 'node:crypto';
import {
  getUpstreamErrorStatus,
  parseWithServiceError,
  type SlateWebhookTarget
} from 'slates';
import { z } from 'zod';
import { ContentfulClient } from '../lib/client';
import { invalid, malformed, resourceId } from '../lib/schemas';
import { topics } from './event-schemas';

const region = z.enum(['us', 'eu']);
const target = z.object({ spaceId: resourceId, region });
const generatedId = z.string().regex(/^[a-f0-9]{32}$/);
const secretHeader = 'X-Callback-Token';
export const registration = target.extend({
  hookId: generatedId,
  secret: z.string().regex(/^[a-f0-9]{64}$/)
});
const idOf = (item: z.infer<typeof target>) => `${item.region}:${item.spaceId}`;
const hookName = (id: string) => `Content events ${id}`;
const pageToken = z
  .object({
    skip: z.number().int().positive(),
    page: z.number().int().min(1).max(4)
  })
  .strict();
const hookPage = z.object({
  items: z.array(z.object({ sys: z.object({ id: resourceId }) })),
  limit: z.number().int().positive(),
  skip: z.number().int().nonnegative(),
  total: z.number().int().nonnegative()
});
const hookIdentity = z.object({
  sys: z.object({
    id: resourceId,
    type: z.literal('WebhookDefinition'),
    space: z.object({ sys: z.object({ id: resourceId }) })
  }),
  url: z.url(),
  name: z.string()
});
const hook = hookIdentity.extend({
  active: z.literal(true),
  topics: z.array(z.string()),
  filters: z.array(z.unknown()).optional(),
  headers: z.array(z.object({ key: z.string(), secret: z.boolean().optional() })),
  transformation: z.unknown().optional()
});

type Auth = {
  token: string;
  region?: 'us' | 'eu';
  mode?: 'management' | 'delivery' | 'preview';
};
export const resolveAuth = (auth: Auth, legacyRegion: unknown): Auth => {
  if (legacyRegion === undefined) return auth;
  const saved = parseWithServiceError(
    region,
    legacyRegion,
    'Invalid legacy Contentful region.'
  );
  if (auth.region && auth.region !== saved)
    throw invalid('The saved legacy region conflicts with the authentication region.');
  return { ...auth, region: auth.region ?? saved };
};
const management = (auth: Auth, spaceId?: string) =>
  new ContentfulClient({
    token: auth.token,
    region: auth.region ?? 'us',
    mode: auth.mode,
    environmentId: 'master',
    spaceId
  });
const hasManagement = (auth: Auth) => !auth.mode || auth.mode === 'management';
const denied = (error: unknown) => [403, 404].includes(getUpstreamErrorStatus(error) ?? 0);
const httpsUrl = z.url({ protocol: /^https$/ }).refine(value => {
  const url = new URL(value);
  return !url.username && !url.password && !url.hash;
});

const confirmAbsent = async (client: ContentfulClient, hookId: string) => {
  let skip = 0;
  for (let page = 0; page < 5; page++) {
    const result = hookPage.safeParse(await client.getSpaceWebhooks({ skip, limit: 100 }));
    if (!result.success) throw malformed();
    const { items, limit, total, skip: offset } = result.data;
    if (
      offset !== skip ||
      items.length !== Math.max(0, Math.min(total - offset, limit)) ||
      new Set(items.map(item => item.sys.id)).size !== items.length
    )
      throw malformed();
    if (items.some(item => item.sys.id === hookId)) return false;
    if (skip + limit >= total) return true;
    skip += limit;
  }
  return false;
};

const removeHook = async (client: ContentfulClient, id: string) => {
  try {
    await client.deleteSpaceWebhook(id);
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404 || !(await confirmAbsent(client, id)))
      throw error;
  }
};

export const listTargets = async (
  auth: Auth,
  token: unknown,
  warn: (reason: string) => void
) => {
  const paging =
    token === null
      ? { skip: 0, page: 0 }
      : parseWithServiceError(pageToken, token, 'Invalid Contentful discovery page token.');
  const targets: SlateWebhookTarget[] = [];
  if (!hasManagement(auth)) return { targets, nextPageToken: null };
  // Each space needs a webhook-permission probe; bound this to 100 probes per scan.
  const page = await management(auth).getSpaces({ skip: paging.skip, limit: 20 });
  if (page.items.length > 20) throw malformed();
  const seen = new Set<string>();
  for (const space of page.items) {
    const scope = { spaceId: space.sys.id, region: auth.region ?? 'us' } as const;
    if (seen.has(scope.spaceId)) continue;
    seen.add(scope.spaceId);
    try {
      const eligibility = await management(auth, scope.spaceId).getSpaceWebhooks({
        skip: 0,
        limit: 1
      });
      if (!hookPage.safeParse(eligibility).success) throw malformed();
    } catch (error) {
      if (denied(error)) continue;
      throw error;
    }
    targets.push({
      webhookTargetIdentifier: idOf(scope),
      name: space.name ?? space.sys.id,
      metadata: scope,
      webhookTargetPayload: scope,
      targetOwnership: 'single_user'
    });
  }
  const capped = page.nextSkip !== undefined && paging.page === 4;
  if (capped) warn('contentful_webhook_discovery_capped');
  return {
    targets,
    nextPageToken:
      capped || page.nextSkip === undefined
        ? null
        : { skip: page.nextSkip, page: paging.page + 1 },
    ...(capped ? { isPartial: true } : {})
  };
};

export const register = async (
  auth: Auth,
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
    'Invalid Contentful webhook target.'
  );
  const url = parseWithServiceError(
    httpsUrl,
    input.webhookUrl,
    'Provide a public HTTPS webhook URL.'
  );
  if (
    !hasManagement(auth) ||
    scope.region !== (auth.region ?? 'us') ||
    idOf(scope) !== input.webhookTargetIdentifier
  )
    throw invalid(
      'The webhook target does not match the authorized Contentful region and space.'
    );
  const client = management(auth, scope.spaceId);
  if ((await client.getSpace()).sys.id !== scope.spaceId) throw malformed();
  const hookId = randomBytes(16).toString('hex');
  const secret = randomBytes(32).toString('hex');
  const name = hookName(hookId);
  const expected = new Set(topics);
  const isOwned = (actual: z.infer<typeof hookIdentity>) =>
    actual.sys.id === hookId &&
    actual.sys.space.sys.id === scope.spaceId &&
    actual.url === url &&
    actual.name === name;
  const confirmsOwnership = (value: unknown) => {
    const result = hookIdentity.safeParse(value);
    return result.success && isOwned(result.data);
  };
  const verify = (value: unknown) => {
    const result = hook.safeParse(value);
    if (!result.success) throw malformed();
    const actual = result.data;
    if (
      !isOwned(actual) ||
      actual.topics.length !== expected.size ||
      new Set(actual.topics).size !== expected.size ||
      actual.topics.some(topic => !expected.has(topic)) ||
      actual.filters?.length ||
      actual.transformation != null ||
      actual.headers.length !== 1 ||
      actual.headers[0]?.key.toLowerCase() !== secretHeader.toLowerCase() ||
      actual.headers[0]?.secret !== true
    )
      throw malformed();
  };
  let ownsHook = false;
  try {
    const created = await client.putSpaceWebhook(hookId, {
      url,
      name,
      topics,
      active: true,
      filters: [],
      headers: [{ key: secretHeader, secret: true, value: `Bearer ${secret}` }]
    });
    ownsHook = confirmsOwnership(created);
    verify(created);
    verify(await client.getSpaceWebhook(hookId));
  } catch (error) {
    try {
      // Only this attempt knows the generated ID. The PUT may have committed before it failed.
      ownsHook ||= confirmsOwnership(await client.getSpaceWebhook(hookId));
      if (ownsHook) await removeHook(client, hookId);
    } catch (cleanupError) {
      if (ownsHook || getUpstreamErrorStatus(cleanupError) !== 404)
        warn('contentful_webhook_register_rollback_failed');
    }
    throw error;
  }
  return {
    webhookRegistrationIdentifier: hookId,
    webhookRegistrationPayload: { ...scope, hookId, secret }
  };
};

export const unregister = async (auth: Auth, payload: unknown) => {
  const scope = parseWithServiceError(
    registration,
    payload,
    'Invalid saved Contentful webhook registration.'
  );
  if (!hasManagement(auth) || scope.region !== (auth.region ?? 'us'))
    throw invalid('Use Contentful management credentials from the registered region.');
  const client = management(auth, scope.spaceId);
  if ((await client.getSpace()).sys.id !== scope.spaceId) throw malformed();
  await removeHook(client, scope.hookId);
};

export { hookName, secretHeader };
