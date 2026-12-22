import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const id = z.string().min(1);
const object = z.record(z.string(), z.unknown());
const taskRun = z.looseObject({ task_id: id, execution_id: id });
const session = z.looseObject({ session_id: id });
const batch = z.looseObject({ batch_id: id, status: id });
const intervention = session.extend({ request_id: id });
const identity = z.looseObject({ identity_id: id, application_id: id });
const eventTypes = {
  'task.completed': ['Task Completed', taskRun],
  'task.failed': ['Task Failed', taskRun.extend({ error: object })],
  'task.cancelled': ['Task Cancelled', taskRun],
  'task.healed': [
    'Task Healed',
    z.looseObject({ task_id: id, healed_task_version_id: id, source_execution_id: id })
  ],
  'session.ready': ['Session Ready', session.extend({ request_id: id })],
  'session.completed': ['Session Completed', session],
  'session.failed': ['Session Failed', session.extend({ reason: id })],
  'session.recording.ready': ['Session Recording Ready', session],
  'batch.completed': ['Batch Completed', batch],
  'batch.failed': ['Batch Failed', batch],
  'intervention.requested': ['Human Input Requested', intervention],
  'intervention.resolved': ['Human Input Resolved', intervention],
  'identity.authenticated': ['Identity Authenticated', identity],
  'identity.authentication_failed': [
    'Identity Authentication Failed',
    identity.extend({ failure_type: id })
  ]
} satisfies Record<string, [string, z.ZodType]>;
const types = Object.keys(eventTypes);
const isSupported = (type: string): type is keyof typeof eventTypes =>
  Object.hasOwn(eventTypes, type);
const envelope = z.looseObject({
  id,
  type: id,
  created: z.iso.datetime({ offset: true }),
  project_id: id,
  text: z.string(),
  data: object
});
const output = envelope.extend({
  taskId: id.optional(),
  sessionId: id.optional(),
  batchId: id.optional(),
  identityId: id.optional()
});

const targetId = 'current_project';
const project = z.object({ id, project_id: id });
const hook = project.extend({
  url: z.url(),
  enabled: z.boolean(),
  subscribed_events: z.array(id)
});
const webhookList = z.object({
  webhooks: z.array(project.extend({ url: z.url().optional() }))
});
const target = z.object({ scope: z.literal(targetId), projectId: id.optional() });
const registered = z.object({ projectId: id, hookId: id, secret: id });
const deleted = z.object({ ok: z.literal(true) });

async function checkProject(client: Client, saved: string | undefined) {
  const { webhooks } = parseWithServiceError(
    webhookList,
    await client.listWebhooks(),
    'Anchor Browser returned an invalid webhook list.'
  );
  const projects = new Set(webhooks.map(h => h.project_id));
  if (projects.size > 1 || (saved && projects.size > 0 && !projects.has(saved))) {
    throw createApiServiceError(
      'The Anchor Browser project no longer matches this registration.'
    );
  }
  return webhooks;
}

export const anchorEvents = triggerGroup(spec, {
  key: 'anchor_events',
  name: 'Anchor Browser Events',
  eventSchema: envelope
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null) {
          throw createApiServiceError('Invalid Anchor Browser webhook discovery page token.');
        }
        const client = new Client(ctx.auth);
        const webhooks = await checkProject(client, undefined).catch(error => {
          if ([403, 404].includes(getUpstreamErrorStatus(error) ?? 0)) return null;
          throw error;
        });
        if (!webhooks) {
          ctx.warn('anchor_browser_webhook_project_inaccessible');
          return { targets: [], nextPageToken: null, isPartial: true };
        }
        // Empty projects do not expose an ID here. Keep a stable per-connection target
        // and bind the actual project ID from the create response before accepting events.
        return {
          nextPageToken: null,
          targets: [
            {
              webhookTargetIdentifier: targetId,
              webhookTargetPayload: { scope: targetId, projectId: webhooks[0]?.project_id },
              targetOwnership: 'single_user',
              name: 'Connected Anchor Browser project',
              metadata: {}
            }
          ]
        };
      },
      webhookRegister: async ctx => {
        const { webhookTargetIdentifier, webhookTargetPayload, webhookUrl } = ctx.input;
        const selection = parseWithServiceError(
          target,
          webhookTargetPayload,
          'Invalid Anchor Browser webhook target.'
        );
        if (webhookTargetIdentifier !== selection.scope) {
          throw createApiServiceError('The Anchor Browser webhook target does not match.');
        }
        const url = URL.canParse(webhookUrl) ? new URL(webhookUrl) : null;
        if (
          !url ||
          url.protocol !== 'https:' ||
          url.username ||
          url.password ||
          webhookUrl.length > 2048
        ) {
          throw createApiServiceError(
            'Anchor Browser needs a public HTTPS webhook URL of at most 2048 characters.'
          );
        }
        const client = new Client(ctx.auth);
        const webhooks = await checkProject(client, selection.projectId);
        const expectedProjectId = webhooks[0]?.project_id ?? selection.projectId;
        const existing = new Set(webhooks.map(h => h.id));
        const remove = async (id: string) => {
          parseWithServiceError(
            deleted,
            await client.deleteWebhook(id),
            'Anchor Browser did not confirm removal of the invalid webhook.'
          );
        };
        const rollBackUnidentifiedHook = async () => {
          const candidates = (await checkProject(client, expectedProjectId)).filter(
            h => !existing.has(h.id) && h.url === webhookUrl
          );
          if (candidates.length === 1) await remove(candidates[0]!.id);
          if (candidates.length > 1) ctx.warn('anchor_browser_webhook_rollback_ambiguous');
        };
        let raw: unknown;
        try {
          raw = await client.createWebhook(webhookUrl, types);
        } catch (error) {
          const status = getUpstreamErrorStatus(error);
          if (status === undefined || status === 408 || status >= 500) {
            await rollBackUnidentifiedHook();
          }
          if (status === 409) {
            throw createApiServiceError(
              'This Anchor Browser project has no free webhook slots. Each callback connection needs one of the project’s five slots.',
              { upstreamStatus: status }
            );
          }
          throw error;
        }
        const parsed = hook.extend({ secret: id }).safeParse(raw);
        if (
          !parsed.success ||
          existing.has(parsed.data.id) ||
          parsed.data.url !== webhookUrl ||
          !parsed.data.enabled ||
          (expectedProjectId && parsed.data.project_id !== expectedProjectId) ||
          parsed.data.subscribed_events.length !== types.length ||
          !types.every(type => parsed.data.subscribed_events.includes(type))
        ) {
          const createdId = z.object({ id }).safeParse(raw);
          if (!createdId.success) await rollBackUnidentifiedHook();
          else if (!existing.has(createdId.data.id)) await remove(createdId.data.id);
          throw createApiServiceError(
            'Anchor Browser returned an invalid webhook configuration.'
          );
        }
        return {
          webhookRegistrationIdentifier: parsed.data.id,
          webhookRegistrationPayload: {
            hookId: parsed.data.id,
            projectId: parsed.data.project_id,
            secret: parsed.data.secret
          }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registered,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Anchor Browser webhook.'
        );
        const client = new Client(ctx.auth);
        try {
          const current = parseWithServiceError(
            project,
            await client.getWebhook(saved.hookId),
            'Anchor Browser returned an invalid webhook.'
          );
          if (current.id !== saved.hookId || current.project_id !== saved.projectId) {
            throw createApiServiceError(
              'The saved Anchor Browser webhook belongs to a different project.'
            );
          }
          parseWithServiceError(
            deleted,
            await client.deleteWebhook(saved.hookId),
            'Anchor Browser did not confirm webhook removal.'
          );
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
          const webhooks = await checkProject(client, saved.projectId);
          if (webhooks.some(h => h.id === saved.hookId)) throw error;
          // A scoped list with no rows proves no identity. A deleted hook's
          // history is still readable with that project's key during retention.
          if (webhooks.length === 0) await client.verifyWebhookHistoryAccess(saved.hookId);
        }
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn(`anchor_browser_webhook_${reason}`);
        return skipWebhook(`anchor_browser_webhook_${reason}`, { status, headers, body: '' });
      };
      const saved = registered.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const ts = request.headers.get('Anchor-Timestamp');
      const signature = /^t=(\d{1,12}),v1=([a-f0-9]{64})$/.exec(
        request.headers.get('Anchor-Signature') ?? ''
      );
      if (!ts || !signature || ts !== signature[1]) return skip('signature_invalid', 401);
      if (Math.abs(Date.now() / 1000 - Number(ts)) > 120) return skip('signature_stale', 400);
      let payload: unknown;
      try {
        const raw = Buffer.from(await request.arrayBuffer());
        if (
          !verifyHmacSignature({
            secret: saved.data.secret,
            payload: Buffer.concat([Buffer.from(`v0:${ts}:`), raw]),
            signature: signature[2]!,
            digest: 'hex'
          })
        )
          return skip('signature_invalid', 401);
        payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('body_invalid', 400);
      }
      const parsed = envelope.safeParse(payload);
      if (!parsed.success) return skip('envelope_invalid', 400);
      const event = parsed.data;
      if (event.project_id !== saved.data.projectId) return skip('project_mismatch', 403);
      if (request.headers.get('Anchor-Event') !== event.type)
        return skip('type_mismatch', 400);
      if (!isSupported(event.type)) return skip('event_unsupported', 200);
      if (!eventTypes[event.type][1].safeParse(event.data).success)
        return skip('event_invalid', 400);
      // Automatic webhook delivery is routed by project subscription.
      return {
        events: [{ payload: event, matchers: [], idempotencyKey: event.id }],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => [])
  .build();

export const anchorTriggers = Object.entries(eventTypes).map(([type, [name, data]]) => {
  const input = envelope.extend({ type: z.literal(type), data });
  return SlateTrigger.create(spec, { key: type.replaceAll('.', '_'), name })
    .triggerGroup(anchorEvents)
    .input(input)
    .output(output)
    .eventAttributes(['project_id', 'taskId', 'sessionId', 'batchId', 'identityId'])
    .matches(payload => input.safeParse(payload).success)
    .map(async ({ input }) => {
      const field = (key: string) => {
        const value = (input.data as Record<string, unknown>)[key];
        return typeof value === 'string' && value ? value : undefined;
      };
      return {
        type,
        id: input.id,
        output: {
          ...input,
          data: input.data as Record<string, unknown>,
          taskId: field('task_id'),
          sessionId: field('session_id'),
          batchId: field('batch_id'),
          identityId: field('identity_id')
        }
      };
    })
    .build();
});
