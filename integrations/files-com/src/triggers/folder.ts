import { Buffer } from 'node:buffer';
import { createHash, randomBytes } from 'node:crypto';
import {
  getUpstreamErrorStatus,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { createClient, type FilesComClient } from '../lib/client';
import {
  filePath,
  incomplete,
  nativeCount,
  nativeId,
  pathKey,
  reject
} from '../lib/contracts';
import { spec } from '../spec';

const kinds = [
  ['entry_created', 'Entry Created', 'create', 'entry.created'],
  ['entry_read', 'Entry Read', 'read', 'entry.read'],
  ['entry_updated', 'Entry Updated', 'update', 'entry.updated'],
  ['entry_deleted', 'Entry Deleted', 'destroy', 'entry.deleted'],
  ['entry_moved', 'Entry Moved or Renamed', 'move', 'entry.moved'],
  ['entry_copied', 'Entry Copied', 'copy', 'entry.copied']
] as const;
const actions = kinds.map(kind => kind[2]);
const timestamp = z.iso.datetime({ offset: true });
const marker = z.string().regex(/^[a-f0-9]{32}$/);
const folderPath = z.string().refine(value => {
  try {
    filePath(value, true);
    return true;
  } catch {
    return false;
  }
});
const target = z.object({
  siteId: z.number().int().positive(),
  workspaceId: z.number().int().nonnegative(),
  path: folderPath
});
const endpoint = z.url({ protocol: /^https$/ }).refine(value => {
  const url = new URL(value);
  return !url.username && !url.password && !url.hash;
});
const registration = target.extend({
  behaviorId: z.number().int().positive(),
  marker,
  secret: z.string().regex(/^[a-f0-9]{64}$/),
  endpoint
});
type Registration = z.infer<typeof registration>;
const output = z.object({
  watcherPath: z.string(),
  path: z.string().min(1),
  destination: z.string().nullish(),
  occurredAt: timestamp,
  action: z.enum(['create', 'read', 'update', 'destroy', 'move', 'copy', 'archived_delete']),
  entryType: z.string().nullish(),
  size: z.number().int().nonnegative().nullish(),
  username: z.string().nullish(),
  interface: z.string().nullish()
});
const event = output.extend({ eventId: z.string().min(1) });
const envelope = z.object({ action: z.string().min(1), webhook_registration: marker });
const body = envelope.extend({
  path: output.shape.path,
  destination: output.shape.destination,
  at: timestamp,
  type: output.shape.entryType,
  size: output.shape.size,
  username: output.shape.username,
  interface: output.shape.interface
});
const config = z.object({
  urls: z.array(z.string()),
  method: z.literal('POST'),
  encoding: z.literal('JSON'),
  triggers: z.array(z.string()),
  body: z.object({ webhook_registration: marker }),
  verification_token: registration.shape.secret,
  file_as_body: z.literal(false).optional(),
  file_form_field: z.literal('').nullish()
});

const targetId = (scope: z.infer<typeof target>) =>
  JSON.stringify([scope.siteId, scope.workspaceId, pathKey(scope.path)]);
type Scope = Pick<z.infer<typeof target>, 'siteId' | 'workspaceId'>;
const sameScope = (a: Scope, b: Scope) =>
  a.siteId === b.siteId && a.workspaceId === b.workspaceId;
const contains = (folder: string, value: string) => {
  const parent = pathKey(folder);
  const child = pathKey(value);
  return !parent || child === parent || child.startsWith(`${parent}/`);
};
const denied = (error: unknown) => [403, 404].includes(getUpstreamErrorStatus(error) ?? 0);

async function keyScope(client: FilesComClient) {
  const key = await client.getCurrentApiKey();
  return {
    siteId: nativeId(key.site_id),
    workspaceId: nativeCount(key.workspace_id) ?? 0,
    userId: nativeCount(key.user_id) || undefined,
    full: key.permission_set === 'full'
  };
}

async function canManageRoot(
  client: FilesComClient,
  scope: Awaited<ReturnType<typeof keyScope>>
) {
  if (!scope.full) return false;
  if (!scope.userId) return true;
  try {
    const user = await client.getUser(scope.userId);
    return (
      user.site_admin === true ||
      (user.workspace_admin === true &&
        user.workspace_id === scope.workspaceId &&
        scope.workspaceId !== 0)
    );
  } catch (error) {
    if (!denied(error)) throw error;
    return false;
  }
}

async function managedFolders(
  client: FilesComClient,
  scope: Awaited<ReturnType<typeof keyScope>>
) {
  if (!scope.full) return { paths: [], partial: false, wholeWorkspace: false };
  if (await canManageRoot(client, scope))
    return { paths: [''], partial: false, wholeWorkspace: true };
  const userId = scope.userId;
  if (!userId) return incomplete();
  const paths = new Map<string, string>();
  const addFolder = (path: string) => {
    const key = pathKey(path);
    // Virtual workspace/site mounts are not settings targets in this API context.
    if (key === '_' || key.startsWith('_/')) return;
    paths.set(key, path);
  };
  let delegatedDefaultRoot = false;
  const cursors = new Set<string>();
  let cursor: string | undefined;
  for (let count = 0; count < 10; count++) {
    let page: Awaited<ReturnType<FilesComClient['listPermissions']>>;
    try {
      page = await client.listPermissions({
        userId,
        includeGroups: true,
        cursor
      });
    } catch (error) {
      if (!cursor && denied(error))
        return { paths: [], partial: false, wholeWorkspace: false };
      throw error;
    }
    for (const grant of page.permissions) {
      if (
        grant.permission !== 'admin' ||
        (grant.site_id != null && grant.site_id !== scope.siteId)
      )
        continue;
      const path = filePath(grant.path, true);
      if (!path) {
        if (scope.workspaceId !== 0)
          return { paths: [''], partial: false, wholeWorkspace: true };
        // The Default Workspace's root may be restricted to Site Administrators.
        // An inherited folder-admin grant still permits changes below that root.
        delegatedDefaultRoot = true;
      } else {
        addFolder(path);
      }
    }
    if (!page.cursor) break;
    if (cursors.has(page.cursor)) incomplete();
    cursors.add(page.cursor);
    cursor = page.cursor;
    if (count === 9) return { paths: [], partial: true, wholeWorkspace: false };
  }
  let partial = false;
  if (delegatedDefaultRoot) {
    cursors.clear();
    cursor = undefined;
    for (let count = 0; count < 10; count++) {
      try {
        const page = await client.listFolder('', { type: 'folder', perPage: 100, cursor });
        for (const folder of page.entries) {
          if (folder.type !== 'directory') continue;
          const path = filePath(folder.path);
          if (!path.includes('/')) addFolder(path);
        }
        if (!page.cursor) break;
        if (cursors.has(page.cursor)) incomplete();
        cursors.add(page.cursor);
        cursor = page.cursor;
        if (count === 9) partial = true;
      } catch (error) {
        if (!denied(error)) throw error;
        partial = true;
        break;
      }
    }
  }
  const roots: string[] = [];
  for (const path of [...paths.values()].sort((a, b) => a.length - b.length)) {
    if (!roots.some(root => contains(root, path))) roots.push(path);
  }
  return { paths: roots, partial, wholeWorkspace: false };
}

const valueObject = (value: unknown) => {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
};

function isOwned(row: Record<string, unknown>, saved: Registration) {
  return row.id === saved.behaviorId && hasBinding(row, saved);
}

function hasBinding(row: Record<string, unknown>, saved: Omit<Registration, 'behaviorId'>) {
  const shape = z
    .object({
      urls: z.array(z.string()),
      body: config.shape.body
    })
    .safeParse(valueObject(row.value));
  return (
    row.behavior === 'webhook' &&
    row.inherited !== true &&
    row.managed !== true &&
    shape.success &&
    shape.data.urls.length === 1 &&
    shape.data.urls[0] === saved.endpoint &&
    shape.data.body.webhook_registration === saved.marker
  );
}

function matchesConfig(row: Record<string, unknown>, saved: Registration) {
  const value = config.safeParse(valueObject(row.value));
  return (
    isOwned(row, saved) &&
    isAtTargetPath(row, saved.path) &&
    row.recursive === true &&
    value.success &&
    timingSafeStringEqual(saved.secret, value.data.verification_token) &&
    value.data.triggers.length === actions.length &&
    actions.every(action => value.data.triggers.includes(action))
  );
}

const isAtTargetPath = (row: Record<string, unknown>, path: string) =>
  typeof row.path === 'string' && pathKey(row.path) === pathKey(path);

async function findBehavior(
  client: FilesComClient,
  path: string,
  predicate: (row: Record<string, unknown>) => boolean
) {
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < 10; page++) {
    const result = await client.listFolderBehaviors(path, cursor);
    const match = result.data.find(predicate);
    if (match || !result.cursor) return match;
    if (seen.has(result.cursor)) incomplete();
    seen.add(result.cursor);
    cursor = result.cursor;
  }
  return reject(
    'Files.com webhook identity could not be verified within the behavior list limit.'
  );
}

async function requireAbsent(client: FilesComClient, saved: Registration) {
  const scope = await keyScope(client);
  const folders = await managedFolders(client, scope);
  if (!sameScope(scope, saved) || !folders.wholeWorkspace)
    reject(
      'Files.com webhook absence cannot be verified without administrator visibility across the original workspace.'
    );
  if (await findBehavior(client, '', item => item.id === saved.behaviorId))
    reject('Files.com still lists the saved webhook behavior.');
}

export const folderEvents = triggerGroup(spec, {
  key: 'folder_events',
  name: 'Folder Activity',
  eventSchema: event
})
  // Automatic webhook delivery is routed through the saved target subscription.
  .routingMatchers(async () => [])
  .webhook({
    autoRegistration: {
      async webhookTargetList(ctx) {
        if (ctx.input.pageToken !== null) reject('Invalid Files.com target page token.');
        const client = createClient(ctx.auth, ctx.config);
        const scope = await keyScope(client);
        const { paths, partial } = await managedFolders(client, scope);
        if (partial) ctx.warn('filescom_webhook_permission_scan_limit');
        return {
          targets: paths.map(path => {
            const payload = { siteId: scope.siteId, workspaceId: scope.workspaceId, path };
            return {
              name: path || 'Workspace root',
              webhookTargetIdentifier: targetId(payload),
              webhookTargetPayload: payload,
              targetOwnership: 'multi_user' as const,
              metadata: payload
            };
          }),
          nextPageToken: null,
          isPartial: partial
        };
      },
      async webhookRegister(ctx) {
        const parsed = target.safeParse(ctx.input.webhookTargetPayload);
        const url = endpoint.safeParse(ctx.input.webhookUrl);
        if (
          !parsed.success ||
          !url.success ||
          targetId(parsed.data) !== ctx.input.webhookTargetIdentifier
        )
          return reject('Invalid Files.com webhook target or HTTPS endpoint.');
        const client = createClient(ctx.auth, ctx.config);
        const scope = await keyScope(client);
        if (!sameScope(scope, parsed.data) || !scope.full)
          reject('The Files.com key no longer belongs to the webhook target workspace.');
        const path = filePath(parsed.data.path, true);
        if (!path && scope.workspaceId === 0 && !(await canManageRoot(client, scope)))
          reject(
            'A Site Administrator is required to register for the Default Workspace root.'
          );
        const watch = randomBytes(16).toString('hex');
        const secret = randomBytes(32).toString('hex');
        const response = await client.createFolderWebhook(path, {
          urls: [url.data],
          method: 'POST',
          encoding: 'JSON',
          triggers: actions,
          verification_token: secret,
          body: { webhook_registration: watch }
        });
        const binding = {
          ...parsed.data,
          path,
          endpoint: url.data,
          marker: watch,
          secret
        };
        const createdId = registration.shape.behaviorId.safeParse(response.id);
        if (!createdId.success) {
          const created = await findBehavior(
            client,
            path,
            item => isAtTargetPath(item, path) && hasBinding(item, binding)
          );
          if (created) await client.deleteFolderWebhook(nativeId(created.id));
          return incomplete();
        }
        const saved = { ...binding, behaviorId: createdId.data };
        try {
          if (
            !matchesConfig(response, saved) ||
            !matchesConfig(await client.getFolderWebhook(saved.behaviorId), saved)
          )
            incomplete();
        } catch (error) {
          await client.deleteFolderWebhook(saved.behaviorId);
          throw error;
        }
        return {
          webhookRegistrationIdentifier: String(saved.behaviorId),
          webhookRegistrationPayload: saved
        };
      },
      async webhookUnregister(ctx) {
        const parsed = registration.safeParse(ctx.input.webhookRegistrationPayload);
        if (!parsed.success) return reject('Invalid saved Files.com webhook.');
        const saved = parsed.data;
        const client = createClient(ctx.auth, ctx.config);
        const scope = await keyScope(client);
        if (!scope.full || !sameScope(scope, saved))
          reject('The Files.com key does not match the saved webhook workspace.');
        try {
          const current = await client.getFolderWebhook(saved.behaviorId);
          if (!isOwned(current, saved))
            reject('The Files.com webhook no longer matches its saved identity.');
          await client.deleteFolderWebhook(saved.behaviorId);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
          await requireAbsent(client, saved);
        }
      }
    },
    async process(ctx) {
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn(`filescom_webhook_${reason}`);
        return skipWebhook(`filescom_webhook_${reason}`, { status, headers, body: '' });
      };
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      const request = ctx.input.request;
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const signature = request.headers.get('x-files-signature-v2') ?? '';
      if (!/^[a-f0-9]{64}$/.test(signature)) return skip('signature_malformed', 401);
      const raw = Buffer.from(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: saved.data.secret,
          signature,
          digest: 'hex',
          payload: raw
        })
      )
        return skip('signature_invalid', 401);
      let value: unknown;
      try {
        value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('body_invalid', 400);
      }
      const header = envelope.safeParse(value);
      if (!header.success) return skip('envelope_invalid', 400);
      if (header.data.webhook_registration !== saved.data.marker)
        return skip('identity_mismatch', 403);
      const action = output.shape.action.safeParse(header.data.action);
      if (!action.success) return skip('event_unsupported', 200);
      const parsed = body.safeParse(value);
      if (!parsed.success) return skip('payload_invalid', 400);
      const item = parsed.data;
      const age = Date.now() - Date.parse(item.at);
      // Files.com signs the activity timestamp, not an attempt timestamp.
      if (age < -5 * 60_000 || age > (3 * 24 * 60 + 15) * 60_000)
        return skip('timestamp_outside_window', 401);
      try {
        if (
          !contains(saved.data.path, item.path) &&
          (!item.destination || !contains(saved.data.path, item.destination))
        )
          return skip('folder_mismatch', 403);
      } catch {
        return skip('payload_invalid', 400);
      }
      const eventId = createHash('sha256').update(raw).digest('hex');
      return {
        events: [
          {
            idempotencyKey: eventId,
            matchers: [],
            payload: {
              eventId,
              watcherPath: saved.data.path || '/',
              path: item.path,
              destination: item.destination,
              occurredAt: item.at,
              action: action.data,
              entryType: item.type,
              size: item.size,
              username: item.username,
              interface: item.interface
            }
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .build();

export const folderTriggers = kinds.map(([key, name, action, type]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(folderEvents)
    .input(event)
    .output(output)
    .eventAttributes(['watcherPath', 'path', 'action', 'entryType'])
    .matches(value => {
      const parsed = event.safeParse(value);
      return (
        parsed.success &&
        (parsed.data.action === action ||
          (action === 'destroy' && parsed.data.action === 'archived_delete'))
      );
    })
    .map(async ({ input: { eventId, ...output } }) => ({ type, id: eventId, output }))
    .build()
);
