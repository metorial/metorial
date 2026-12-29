import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { AttioClient } from '../lib/client';
import { spec } from '../spec';
import {
  deliveredRecordEvent,
  recordEvent,
  recordEventType,
  webhookEnvelope
} from './event-schemas';

const targetSchema = z.object({ workspaceId: z.uuid(), clientId: z.uuid() });
const registrationSchema = targetSchema.extend({
  webhookId: z.uuid(),
  secret: z.string().min(1).max(256)
});
const identitySchema = z.object({
  active: z.literal(true),
  token_level: z.string(),
  scope: z.string(),
  workspace_id: z.uuid(),
  client_id: z.uuid(),
  workspace_name: z.string().optional()
});
const hookIdentity = z.object({ workspace_id: z.uuid(), webhook_id: z.uuid() });
const createdHook = z.object({
  id: hookIdentity,
  secret: registrationSchema.shape.secret,
  status: z.literal('active'),
  target_url: z.string(),
  subscriptions: z.array(
    z.object({
      event_type: recordEventType,
      filter: z.union([z.null(), z.strictObject({ $and: z.tuple([]) })]).optional()
    })
  )
});
const listedHooks = z.array(z.object({ id: hookIdentity, target_url: z.string().optional() }));
const targetId = (target: z.infer<typeof targetSchema>) =>
  `${target.workspaceId}:${target.clientId}`;

const resolveTarget = async (client: AttioClient) => {
  const identity = parseWithServiceError(
    identitySchema,
    await client.identifyWebhookCredential(),
    'Attio did not return an active credential with a workspace and app identity.'
  );
  if (
    identity.token_level !== 'workspace' ||
    !identity.scope.split(/\s+/).includes('webhook:read-write')
  )
    return null;

  return {
    workspaceId: identity.workspace_id,
    clientId: identity.client_id,
    name: identity.workspace_name || identity.workspace_id
  };
};

const deleteWebhook = async (
  client: AttioClient,
  saved: z.infer<typeof targetSchema> & { webhookId: string }
) => {
  try {
    await client.deleteWebhook(saved.webhookId);
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;

    // Verify absence in the same workspace and app. Never treat a partial list as proof.
    const limit = 100;
    for (let offset = 0; offset < 1000; offset += limit) {
      const hooks = parseWithServiceError(
        listedHooks,
        await client.listWebhooks({ limit, offset }),
        'Attio did not return a valid webhook list.'
      );
      if (
        hooks.some(
          hook =>
            hook.id.workspace_id !== saved.workspaceId ||
            hook.id.webhook_id === saved.webhookId
        )
      ) {
        throw error;
      }
      if (hooks.length < limit) return;
    }
    throw error;
  }
};

export const recordEvents = triggerGroup(spec, {
  key: 'record_events',
  name: 'Attio Record Events',
  description:
    'Receive record creation, attribute update, and deletion events in an Attio workspace.',
  eventSchema: deliveredRecordEvent
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken != null) {
          throw createApiServiceError(
            'Attio workspaces do not support webhook target pagination.'
          );
        }
        let target: Awaited<ReturnType<typeof resolveTarget>>;
        try {
          target = await resolveTarget(new AttioClient(ctx.auth));
        } catch (error) {
          if (![403, 404].includes(getUpstreamErrorStatus(error) ?? 0)) throw error;
          target = null;
        }
        if (!target) return { targets: [], nextPageToken: null };
        const { name, ...identity } = target;
        return {
          targets: [
            {
              webhookTargetIdentifier: targetId(identity),
              webhookTargetPayload: identity,
              name,
              metadata: { workspaceId: identity.workspaceId },
              targetOwnership: 'multi_user'
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const client = new AttioClient(ctx.auth);
        const saved = parseWithServiceError(
          targetSchema,
          ctx.input.webhookTargetPayload,
          'The selected Attio workspace is invalid.'
        );
        const current = await resolveTarget(client);
        if (
          !current ||
          targetId(saved) !== targetId(current) ||
          ctx.input.webhookTargetIdentifier !== targetId(saved)
        ) {
          throw createApiServiceError(
            'The Attio credential does not match the selected workspace and app or cannot manage webhooks.'
          );
        }
        const url = z.url({ protocol: /^https$/ }).safeParse(ctx.input.webhookUrl);
        if (!url.success || new URL(url.data).username || new URL(url.data).password) {
          throw createApiServiceError(
            'Attio requires a public HTTPS callback URL without credentials.'
          );
        }

        const create = () =>
          client.createWebhook(
            url.data,
            recordEventType.options.map(eventType => ({ eventType }))
          );
        const response = await create().catch(async error => {
          if (getUpstreamErrorStatus(error) !== 409) throw error;
          // An earlier webhook is still at this target's own callback URL. Its secret is
          // only shown on creation, so replace it.
          const hooks = parseWithServiceError(
            listedHooks,
            await client.listWebhooks({ limit: 100 }),
            'Attio did not return a valid webhook list.'
          ).filter(item => item.target_url === url.data);
          if (!hooks.length) throw error;
          for (const item of hooks) await client.deleteWebhook(item.id.webhook_id);
          return create();
        });
        const hook = createdHook.safeParse(response);
        if (
          !hook.success ||
          hook.data.id.workspace_id !== saved.workspaceId ||
          hook.data.target_url !== url.data ||
          hook.data.subscriptions.length !== recordEventType.options.length ||
          new Set(hook.data.subscriptions.map(subscription => subscription.event_type))
            .size !== recordEventType.options.length
        ) {
          const id = hookIdentity.pick({ webhook_id: true }).safeParse(response?.id);
          if (id.success)
            await deleteWebhook(client, { ...saved, webhookId: id.data.webhook_id });
          throw createApiServiceError(
            'Attio did not confirm the requested webhook configuration.'
          );
        }
        return {
          webhookRegistrationIdentifier: hook.data.id.webhook_id,
          webhookRegistrationPayload: {
            ...saved,
            webhookId: hook.data.id.webhook_id,
            secret: hook.data.secret
          }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registrationSchema,
          ctx.input.webhookRegistrationPayload,
          'The saved Attio webhook registration is invalid.'
        );
        const client = new AttioClient(ctx.auth);
        const current = await resolveTarget(client);
        if (!current || targetId(saved) !== targetId(current)) {
          throw createApiServiceError(
            'The Attio credential cannot manage webhooks for the saved workspace and app.'
          );
        }
        await deleteWebhook(client, saved);
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `attio_webhook_${reason}`;
        if (status === 200) ctx.info(code);
        else ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const registration = registrationSchema.safeParse(webhookRegistrationPayload);
      if (!registration.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST') return reject('method_invalid', 405, { Allow: 'POST' });
      const signature =
        request.headers.get('attio-signature') ?? request.headers.get('x-attio-signature');
      if (!signature) return reject('signature_missing', 401);
      if (!/^[a-f0-9]{64}$/i.test(signature)) return reject('signature_malformed', 401);

      const raw = new Uint8Array(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: registration.data.secret,
          payload: raw,
          signature: signature.toLowerCase(),
          digest: 'hex'
        })
      ) {
        return reject('signature_invalid', 401);
      }
      // Attio's signature has no timestamp; use its documented retry-stable delivery ID.
      const deliveryId = request.headers.get('idempotency-key');
      if (!deliveryId || !/^[\x21-\x2b\x2d-\x7e]{1,200}$/.test(deliveryId))
        return reject('delivery_id_invalid', 400);

      let rawBody: unknown;
      try {
        rawBody = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return reject('json_invalid', 400);
      }
      const body = webhookEnvelope.safeParse(rawBody);
      if (!body.success) return reject('envelope_invalid', 400);
      if (
        body.data.webhook_id !== registration.data.webhookId ||
        body.data.events.some(event => event.id.workspace_id !== registration.data.workspaceId)
      ) {
        return reject('target_mismatch', 403);
      }

      const events: {
        payload: z.infer<typeof deliveredRecordEvent>;
        idempotencyKey: string;
        matchers: [];
      }[] = [];
      for (const [index, rawEvent] of body.data.events.entries()) {
        if (!recordEventType.safeParse(rawEvent.event_type).success) continue;
        const event = recordEvent.safeParse(rawEvent);
        if (!event.success) return reject('event_invalid', 400);
        const deliveryEventId = `${deliveryId}:${index}`;
        // Automatic subscriptions route this event to the saved workspace target.
        events.push({
          payload: { deliveryEventId, event: event.data },
          idempotencyKey: deliveryEventId,
          matchers: []
        });
      }
      if (!events.length) return reject('event_unsupported', 200);
      return { events, response: { status: 200, body: '' } };
    }
  })
  // Automatic webhook routing uses the verified registration's subscriptions.
  .routingMatchers(async () => [])
  .build();
