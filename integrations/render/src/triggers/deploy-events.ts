import { forbiddenError, ServiceError } from '@lowerdeck/error';
import {
  assertNewPageToken,
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { RenderClient } from '../lib/client';
import { spec } from '../spec';

const types = ['deploy_started', 'deploy_ended'] as const;
const pageSize = 100;
const discoveryPages = 10;
const discoveryProbes = 40;
const ownerIdSchema = z.string().regex(/^(?:tea|usr|own)-[0-9a-z]+$/);
const target = z.object({ ownerId: ownerIdSchema });
const webhookId = z.string().regex(/^whk-[0-9a-z]{20}$/);
const eventId = z.string().regex(/^evt-[0-9a-z]{20}$/);
const cursorSchema = z.string().min(1).max(2048);
const userIdSchema = z.string().min(1);
const memberSchema = z.object({
  userId: userIdSchema,
  status: z.enum(['active', 'inactive']),
  role: z.enum([
    'ADMIN',
    'DEVELOPER',
    'WORKSPACE_CONTRIBUTOR',
    'WORKSPACE_BILLING',
    'WORKSPACE_VIEWER'
  ])
});
const secretSchema = z
  .string()
  .regex(/^whsec_(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/)
  .refine(value => Buffer.from(value.slice(6), 'base64').length >= 16);
const registration = target.extend({
  hookId: webhookId,
  secret: secretSchema,
  url: z.url()
});
const hookSchema = z.object({
  id: webhookId,
  url: z.string(),
  name: z.string(),
  enabled: z.boolean(),
  eventFilter: z.array(z.string())
});
const output = z.object({
  workspaceId: ownerIdSchema,
  eventId,
  serviceId: z.string().min(1),
  serviceName: z.string(),
  occurredAt: z.iso.datetime({ offset: true }),
  status: z.enum(['succeeded', 'failed', 'canceled']).optional()
});
const event = output
  .extend({ eventType: z.enum(types) })
  .refine(value => (value.eventType === 'deploy_ended') === (value.status !== undefined));
const envelope = z.object({
  type: z.string().min(1),
  timestamp: output.shape.occurredAt,
  data: z.object({ id: eventId }).passthrough()
});
const providerDeploy = z.object({
  id: eventId,
  serviceId: output.shape.serviceId,
  serviceName: output.shape.serviceName,
  status: output.shape.status
});
const identity = (ownerId: string) => `render:${ownerId}`;
const eventKey = (payload: z.infer<typeof event>) =>
  `${identity(payload.workspaceId)}:${payload.eventId}`;
type WorkspaceTarget = {
  name: string;
  webhookTargetIdentifier: string;
  webhookTargetPayload: { ownerId: string };
  metadata: { workspaceId: string };
  targetOwnership: 'multi_user';
};

// Scope listings to the exact workspace. Only a complete, authorized list proves absence.
const scanHooks = async (
  client: RenderClient,
  ownerId: string,
  match: (hook: z.infer<typeof hookSchema>) => boolean
) => {
  let cursor: string | undefined;
  const seen = new Set<string>();
  const hookPage = z
    .array(z.object({ cursor: cursorSchema, webhook: hookSchema }))
    .max(pageSize);
  for (let page = 0; page < 2; page++) {
    const hooks = parseWithServiceError(
      hookPage,
      await client.listWebhooks({ ownerId: [ownerId], cursor, limit: pageSize }),
      'Render returned an invalid webhook list.'
    );
    const found = hooks.find(item => match(item.webhook));
    if (found) return found.webhook;
    cursor = hooks.at(-1)?.cursor;
    if (!cursor) return null;
    assertNewPageToken(seen, cursor, () =>
      createApiServiceError('Render repeated a webhook list cursor.')
    );
  }
  throw createApiServiceError('Render did not return a complete webhook list.');
};

const assertWorkspace = async (client: RenderClient, ownerId: string) => {
  const workspace = target.safeParse({ ownerId: (await client.getWorkspace(ownerId))?.id });
  if (!workspace.success || workspace.data.ownerId !== ownerId)
    throw createApiServiceError(
      'The Render workspace no longer matches the configured target.'
    );
};

const unavailable = (error: unknown) => {
  const status = getUpstreamErrorStatus(error);
  return status === 403 || status === 404;
};

const knownNonAdmin = async (client: RenderClient, ownerId: string, userId: string) => {
  try {
    // This endpoint returns team member roles, not the key's effective permissions.
    const members = z.array(z.unknown()).safeParse(await client.listWorkspaceMembers(ownerId));
    if (!members.success) return false;
    for (const raw of members.data) {
      const { data: member } = memberSchema.safeParse(raw);
      if (member?.userId === userId)
        return member.status !== 'active' || member.role !== 'ADMIN';
    }
    return false;
  } catch (error) {
    if (!unavailable(error)) throw error;
    return false;
  }
};

export const deployEvents = triggerGroup(spec, {
  key: 'deploy_events',
  name: 'Deployment Events',
  description: 'Watch deployments starting or ending in a Render workspace.',
  eventSchema: event
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        const pageToken =
          ctx.input.pageToken == null
            ? null
            : parseWithServiceError(
                z.object({
                  cursor: cursorSchema,
                  page: z
                    .number()
                    .int()
                    .min(1)
                    .max(discoveryPages - 1),
                  probes: z.number().int().min(0).max(discoveryProbes)
                }),
                ctx.input.pageToken,
                'Invalid Render workspace page token.'
              );
        const client = new RenderClient(ctx.auth.token);
        const rows = parseWithServiceError(
          z
            .array(
              z.object({
                cursor: cursorSchema,
                owner: z.object({ id: ownerIdSchema, name: z.string().min(1) })
              })
            )
            .max(pageSize),
          await client.listWorkspaces({ cursor: pageToken?.cursor, limit: pageSize }),
          'Render returned an invalid workspace list.'
        );
        const targets: WorkspaceTarget[] = [];
        const seen = new Set<string>();
        let probes = pageToken?.probes ?? 0;
        let capped = false;
        let userId: string | undefined;
        if (
          probes < discoveryProbes &&
          rows.some(({ owner }) => owner.id.startsWith('tea-'))
        ) {
          try {
            userId = userIdSchema.safeParse((await client.getUser())?.id).data;
          } catch (error) {
            if (!unavailable(error)) throw error;
          }
        }
        for (const { owner } of rows) {
          if (seen.has(owner.id)) continue;
          seen.add(owner.id);
          if (probes === discoveryProbes) {
            capped = true;
            break;
          }
          probes++;
          if (
            userId &&
            owner.id.startsWith('tea-') &&
            (await knownNonAdmin(client, owner.id, userId))
          )
            continue;
          try {
            // Read access is not a write grant; creation checks the role and plan.
            await client.listWebhooks({ ownerId: [owner.id], limit: 1 });
          } catch (error) {
            if (unavailable(error)) continue;
            throw error;
          }
          targets.push({
            name: owner.name,
            webhookTargetIdentifier: identity(owner.id),
            webhookTargetPayload: { ownerId: owner.id },
            metadata: { workspaceId: owner.id },
            targetOwnership: 'multi_user' as const
          });
        }
        const cursor = rows.at(-1)?.cursor;
        if (cursor && cursor === pageToken?.cursor)
          throw createApiServiceError('Render repeated a workspace list cursor.');
        const page = (pageToken?.page ?? 0) + 1;
        const isPartial = capped || Boolean(cursor && page === discoveryPages);
        if (isPartial)
          ctx.warn({
            reason: 'render_webhook_discovery_limit',
            message: 'Render workspace discovery reached its page limit.'
          });
        return {
          targets,
          nextPageToken: cursor && !isPartial ? { cursor, page, probes } : null,
          isPartial
        };
      },
      webhookRegister: async ctx => {
        const { ownerId } = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Render webhook target.'
        );
        if (ctx.input.webhookTargetIdentifier !== identity(ownerId))
          throw createApiServiceError(
            'The Render webhook target does not match the workspace.'
          );
        const url = parseWithServiceError(
          z.url({ protocol: /^https$/ }).refine(value => {
            const parsed = new URL(value);
            return !parsed.username && !parsed.password && !parsed.hash;
          }),
          ctx.input.webhookUrl,
          'Render requires a public HTTPS webhook URL.'
        );
        const client = new RenderClient(ctx.auth.token);
        await assertWorkspace(client, ownerId);
        const name = 'Deployment Events';
        const existing = await scanHooks(client, ownerId, hook => hook.url === url);
        const raw = existing
          ? await client.getWebhook(existing.id)
          : await client
              .createWebhook({ ownerId, url, name, enabled: true, eventFilter: [...types] })
              .catch(error => {
                if (getUpstreamErrorStatus(error) !== 403) throw error;
                const denied = new ServiceError(
                  forbiddenError({
                    reason: 'render_webhook_write_denied',
                    message:
                      'Render refused to create the webhook. Use an API key from a workspace admin on Pro or higher. For a scoped key, grant Read & Write under Workspaces → Members, notifications, webhooks, and log and metric streams.'
                  })
                );
                denied.data.upstreamStatus = 403;
                if (error instanceof Error) denied.setParent(error);
                throw denied;
              });
        const parsed = hookSchema.extend({ secret: secretSchema }).safeParse(raw);
        if (
          !parsed.success ||
          parsed.data.url !== url ||
          parsed.data.name !== name ||
          !parsed.data.enabled ||
          parsed.data.eventFilter.length !== types.length ||
          !types.every(type => parsed.data.eventFilter.includes(type)) ||
          (existing && parsed.data.id !== existing.id)
        ) {
          const createdId = webhookId.safeParse(raw?.id);
          if (!existing && createdId.success) await client.deleteWebhook(createdId.data);
          throw createApiServiceError(
            'Render did not return the requested webhook configuration.'
          );
        }
        const { id, secret } = parsed.data;
        return {
          webhookRegistrationIdentifier: id,
          webhookRegistrationPayload: { ownerId, hookId: id, secret, url }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Render webhook.'
        );
        const client = new RenderClient(ctx.auth.token);
        await assertWorkspace(client, saved.ownerId);
        const find = () => scanHooks(client, saved.ownerId, hook => hook.id === saved.hookId);
        const hook = await find();
        if (!hook) return;
        if (hook.url !== saved.url)
          throw createApiServiceError(
            'The Render webhook URL no longer matches the saved registration.'
          );
        try {
          await client.deleteWebhook(saved.hookId);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404 || (await find())) throw error;
        }
      }
    },
    process: async ctx => {
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `render_webhook_${reason}`;
        ctx.warn({ reason: code, message: `Render webhook: ${reason.replaceAll('_', ' ')}.` });
        return skipWebhook(code, { status, headers });
      };
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      const request = ctx.input.request;
      if (request.method !== 'POST') return skip('method_not_allowed', 405, { Allow: 'POST' });
      const id = request.headers.get('webhook-id');
      const timestamp = request.headers.get('webhook-timestamp') ?? '';
      const signatures = (request.headers.get('webhook-signature') ?? '').split(' ');
      if (
        !id ||
        !eventId.safeParse(id).success ||
        !/^[1-9]\d{0,12}$/.test(timestamp) ||
        !signatures.some(value => /^v1,[A-Za-z0-9+/]{43}=$/.test(value))
      )
        return skip('signature_invalid', 401);
      if (Math.abs(Date.now() - Number(timestamp) * 1000) > 300_000)
        return skip('signature_stale', 401);
      const raw = Buffer.from(await request.arrayBuffer());
      const signed = Buffer.concat([Buffer.from(`${id}.${timestamp}.`), raw]);
      const secret = Buffer.from(saved.data.secret.slice(6), 'base64');
      if (
        !signatures.some(signature =>
          verifyHmacSignature({
            secret,
            payload: signed,
            digest: 'base64',
            prefix: 'v1,',
            signature
          })
        )
      )
        return skip('signature_invalid', 401);
      let json: unknown;
      try {
        json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('body_invalid', 400);
      }
      const body = envelope.safeParse(json);
      if (!body.success) return skip('payload_invalid', 400);
      // Render sends no workspace ID; its provider-issued per-hook secret binds the workspace.
      if (id !== body.data.data.id) return skip('identity_mismatch', 403);
      const eventType = event.shape.eventType.safeParse(body.data.type);
      if (!eventType.success) return skip('event_unsupported', 200);
      const data = providerDeploy.safeParse(body.data.data);
      if (!data.success || (eventType.data === 'deploy_ended' && !data.data.status))
        return skip('payload_invalid', 400);
      const payload = {
        workspaceId: saved.data.ownerId,
        eventId: id,
        serviceId: data.data.serviceId,
        serviceName: data.data.serviceName,
        occurredAt: body.data.timestamp,
        status: eventType.data === 'deploy_ended' ? data.data.status : undefined,
        eventType: eventType.data
      };
      return {
        events: [{ payload, idempotencyKey: eventKey(payload), matchers: [] }],
        response: { status: 200 }
      };
    }
  })
  // Automatic webhook routing uses the subscribed workspace, not connection matchers.
  .routingMatchers(async () => [])
  .build();

export const deployTriggers = types.map((type, index) =>
  SlateTrigger.create(spec, {
    key: type,
    name: index === 0 ? 'Deployment Started' : 'Deployment Ended'
  })
    .triggerGroup(deployEvents)
    .input(event)
    .output(output)
    .eventAttributes(['workspaceId', 'serviceId', 'status'])
    .matches(payload => event.safeParse(payload).data?.eventType === type)
    .map(async ctx => {
      const { eventType, ...fields } = ctx.input;
      return {
        type: eventType === 'deploy_started' ? 'deploy.started' : 'deploy.ended',
        id: eventKey(ctx.input),
        output: fields
      };
    })
    .build()
);
