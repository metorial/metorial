import { parseWithServiceError, skipWebhook, triggerGroup, verifyHmacSignature } from 'slates';
import { z } from 'zod';
import { ClickUpClient } from '../lib/client';
import { clickupServiceError, isClickUpNotFoundError } from '../lib/errors';
import { spec } from '../spec';

const numericId = z.union([
  z.string().regex(/^[1-9]\d*$/),
  z.number().int().positive().transform(String)
]);
const hookId = z.string().uuid();
const target = z.object({ workspaceId: numericId, userId: numericId });
const registration = target.extend({ hookId, secret: z.string().min(1) });
export const taskEventNames = ['taskCreated', 'taskStatusUpdated', 'taskDeleted'] as const;
const eventName = z.enum(taskEventNames);
const history = z.object({
  id: z.string().min(1),
  date: z.string().regex(/^\d+$/).optional(),
  parent_id: z.string().optional(),
  field: z.string().optional(),
  user: z
    .object({ id: numericId.or(z.int().transform(String)) })
    .nullable()
    .optional(),
  before: z.unknown().optional(),
  after: z.unknown().optional()
});
const delivery = z.object({
  webhook_id: hookId,
  event: z.string().min(1),
  task_id: z.string().min(1),
  history_items: z.array(history).optional()
});
const createdHook = z.object({
  id: hookId,
  webhook: z.object({
    id: hookId,
    team_id: numericId,
    userid: numericId,
    endpoint: z.string(),
    events: z.array(z.string()),
    // The v2 create response requires health. Check that delivery is active, but don't
    // treat the example's fail_count value as a registration invariant.
    // https://developer.clickup.com/openapi/clickup-api-v2-reference.json
    health: z.object({ status: z.literal('active') }),
    secret: z.string().min(1),
    space_id: z.null().optional(),
    folder_id: z.null().optional(),
    list_id: z.null().optional(),
    task_id: z.null().optional()
  })
});

export const taskEventSchema = z.object({
  event: eventName,
  eventId: z.string(),
  workspaceId: z.string(),
  taskId: z.string(),
  listId: z.string().optional(),
  userId: z.string().optional(),
  occurredAtMs: z.string().optional(),
  field: z.string().optional(),
  before: z.unknown().optional(),
  after: z.unknown().optional()
});

const targetId = ({ workspaceId, userId }: z.infer<typeof target>) =>
  `${workspaceId}:${userId}`;
const getUserId = async (client: ClickUpClient) =>
  parseWithServiceError(
    z.object({ id: numericId }),
    await client.getCurrentUser(),
    'ClickUp returned an invalid user.'
  ).id;
const getWorkspaces = async (client: ClickUpClient) =>
  parseWithServiceError(
    z.array(z.object({ id: numericId, name: z.string().min(1) })),
    await client.getWorkspaces(),
    'ClickUp returned invalid authorized Workspaces.'
  );
const confirmTarget = async (client: ClickUpClient, selected: z.infer<typeof target>) => {
  let [userId, workspaces] = await Promise.all([getUserId(client), getWorkspaces(client)]);
  if (userId !== selected.userId || !workspaces.some(ws => ws.id === selected.workspaceId)) {
    throw clickupServiceError('The ClickUp user or authorized Workspace no longer matches.');
  }
};

// https://developer.clickup.com/docs/webhooks
export const taskEvents = triggerGroup(spec, {
  key: 'task_events',
  name: 'Workspace Task Events',
  description: 'Watch task creation, status changes, and deletion in authorized Workspaces.',
  eventSchema: taskEventSchema
})
  // Automatic webhook delivery is routed through the saved Workspace target.
  .routingMatchers(async () => [])
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken != null) {
          throw clickupServiceError('Invalid ClickUp Workspace discovery page token.');
        }
        let client = new ClickUpClient(ctx.auth);
        let [userId, workspaces] = await Promise.all([
          getUserId(client),
          getWorkspaces(client)
        ]);
        let unique = [...new Map(workspaces.map(ws => [ws.id, ws])).values()].sort((a, b) =>
          a.id.localeCompare(b.id)
        );
        let isPartial = unique.length > 200;
        if (isPartial) ctx.warn({ message: 'clickup_workspace_discovery_limit' });
        return {
          targets: unique.slice(0, 200).map(ws => {
            let payload = { workspaceId: ws.id, userId };
            return {
              webhookTargetIdentifier: targetId(payload),
              name: ws.name,
              targetOwnership: 'single_user' as const,
              metadata: { workspaceId: ws.id },
              webhookTargetPayload: payload
            };
          }),
          nextPageToken: null,
          isPartial
        };
      },
      webhookRegister: async ctx => {
        let selected = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid ClickUp Workspace target.'
        );
        if (targetId(selected) !== ctx.input.webhookTargetIdentifier) {
          throw clickupServiceError('Invalid ClickUp Workspace target identifier.');
        }
        let endpoint = ctx.input.webhookUrl;
        let url = parseWithServiceError(z.string().url(), endpoint, 'Invalid webhook URL.');
        let parsedUrl = new URL(url);
        if (
          parsedUrl.protocol !== 'https:' ||
          parsedUrl.username ||
          parsedUrl.password ||
          parsedUrl.hash
        ) {
          throw clickupServiceError(
            'ClickUp webhooks require an HTTPS URL without credentials or a fragment.'
          );
        }
        let client = new ClickUpClient(ctx.auth);
        await confirmTarget(client, selected);
        let result = await client.createWebhook(selected.workspaceId, {
          endpoint,
          events: [...taskEventNames]
        });
        let parsed = createdHook.safeParse(result);
        if (
          !parsed.success ||
          parsed.data.id !== parsed.data.webhook.id ||
          parsed.data.webhook.team_id !== selected.workspaceId ||
          parsed.data.webhook.userid !== selected.userId ||
          parsed.data.webhook.endpoint !== endpoint ||
          parsed.data.webhook.events.length !== taskEventNames.length ||
          !taskEventNames.every(name => parsed.data.webhook.events.includes(name))
        ) {
          let rollback = z.object({ id: hookId }).safeParse(result);
          if (rollback.success) await client.deleteWebhook(rollback.data.id);
          else {
            let nested = z.object({ webhook: z.object({ id: hookId }) }).safeParse(result);
            if (nested.success) await client.deleteWebhook(nested.data.webhook.id);
          }
          throw clickupServiceError(
            'ClickUp did not confirm the requested webhook configuration.'
          );
        }
        return {
          webhookRegistrationIdentifier: parsed.data.id,
          webhookRegistrationPayload: {
            ...selected,
            hookId: parsed.data.id,
            secret: parsed.data.webhook.secret
          }
        };
      },
      webhookUnregister: async ctx => {
        let saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved ClickUp webhook.'
        );
        let client = new ClickUpClient(ctx.auth);
        await confirmTarget(client, saved);
        try {
          await client.deleteWebhook(saved.hookId);
        } catch (error) {
          if (!isClickUpNotFoundError(error)) throw error;
          let hooks = parseWithServiceError(
            z.array(z.object({ id: hookId })).nullable(),
            await client.getWebhooks(saved.workspaceId),
            'ClickUp returned an invalid webhook list.'
          );
          if (hooks?.some(hook => hook.id === saved.hookId)) throw error;
        }
      }
    },
    process: async ctx => {
      let reject = (reason: string, status: number) => {
        let code = `clickup_webhook_${reason}`;
        ctx.warn({ message: code });
        return skipWebhook(code, {
          status,
          ...(status === 405 ? { headers: { Allow: 'POST' } } : {})
        });
      };
      let saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      let request = ctx.input.request;
      if (request.method !== 'POST') return reject('method_invalid', 405);
      let bytes = new Uint8Array(await request.arrayBuffer());
      let signature = request.headers.get('x-signature');
      if (
        !signature ||
        !/^[a-f0-9]{64}$/.test(signature) ||
        !verifyHmacSignature({
          secret: saved.data.secret,
          payload: bytes,
          signature,
          digest: 'hex'
        })
      ) {
        return reject('signature_invalid', 401);
      }
      let payload: unknown;
      try {
        payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      } catch {
        return reject('json_invalid', 400);
      }
      let header = z.object({ event: z.string(), webhook_id: hookId }).safeParse(payload);
      if (!header.success) return reject('payload_invalid', 400);
      if (header.data.webhook_id !== saved.data.hookId)
        return reject('identity_mismatch', 403);
      let selected = eventName.safeParse(header.data.event);
      if (!selected.success) return reject('event_unsupported', 200);
      let body = delivery.safeParse(payload);
      if (!body.success) return reject('payload_invalid', 400);
      let data = body.data;
      // ClickUp does not provide a signed delivery timestamp. History timestamps describe changes,
      // not delivery. A task may be created/deleted once per ID; status requires a history ID.
      let isStatus = selected.data === 'taskStatusUpdated';
      let changes = isStatus
        ? (data.history_items ?? []).filter(change => change.field === 'status')
        : [data.history_items?.[0]];
      if (!changes.length) return reject('history_missing', 400);
      let events = new Map<string, z.infer<typeof taskEventSchema>>();
      for (let change of changes) {
        let identity = isStatus ? change?.id : data.task_id;
        let eventId = `${saved.data.hookId}:${selected.data}:${identity}`;
        events.set(eventId, {
          event: selected.data,
          eventId,
          workspaceId: saved.data.workspaceId,
          taskId: data.task_id,
          listId: change?.parent_id,
          userId: change?.user?.id,
          occurredAtMs: change?.date,
          field: change?.field,
          before: change?.before,
          after: change?.after
        });
      }
      return {
        events: [...events].map(([idempotencyKey, payload]) => ({
          idempotencyKey,
          payload,
          matchers: []
        })),
        response: { status: 200 }
      };
    }
  })
  .build();
