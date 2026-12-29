import { randomBytes } from 'node:crypto';
import {
  getUpstreamErrorStatus,
  parseWithServiceError,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from '@slates/provider';
import { z } from 'zod';
import type { PipedriveClient } from '../lib/client';
import { pipedriveServiceError } from '../lib/errors';
import { createClient, isApiTokenAuth, type SlateContext } from '../lib/helpers';
import { spec } from '../spec';
import { dealAction, dealEvent, numericId, webhookEnvelope } from './event-schemas';
import {
  belongsTo,
  callbackUrlSchema,
  createdHook,
  createProviderHook,
  findOwnedSubscription,
  recoverWebhook,
  registrationSchema,
  scheduledRegistration,
  targetSchema,
  webhookUser
} from './webhook-subscription';

// The timestamp is when the deal changed, and deliveries can be delayed. Events are
// deduplicated by ID for 24 hours, so accept them for that long.
const maxEventAgeMs = 24 * 60 * 60 * 1000;
const allowedFutureSkewMs = 5 * 60 * 1000;
const profileSchema = z.object({
  success: z.literal(true),
  data: z.object({ id: numericId, company_id: numericId, company_name: z.string().optional() })
});
const listedHooks = z.object({
  success: z.literal(true),
  data: z
    .array(
      z.object({
        id: numericId,
        remove_time: z.iso.datetime({ offset: true }).nullable().optional()
      })
    )
    .nullable()
});

const targetId = (target: z.infer<typeof targetSchema>) =>
  `${target.companyId}:${target.userId}${target.oauthClientId ? `:${target.oauthClientId}` : ''}`;

const resolveTarget = async (client: PipedriveClient, auth: SlateContext['auth']) => {
  const apiToken = isApiTokenAuth(auth);
  if (!apiToken && !auth.oauthClientId) {
    throw pipedriveServiceError(
      'Refresh or reconnect your Pipedrive OAuth connection to enable deal events.'
    );
  }
  const { data: user } = parseWithServiceError(
    profileSchema,
    await client.getCurrentUser(),
    'Pipedrive did not return the current company and user identity.'
  );
  return {
    companyId: user.company_id,
    userId: user.id,
    ...(!apiToken && auth.oauthClientId ? { oauthClientId: auth.oauthClientId } : {}),
    name: user.company_name || `Company ${user.company_id}`
  };
};

const listHooks = async (client: PipedriveClient) =>
  parseWithServiceError(
    listedHooks,
    await client.getWebhooks(),
    'Pipedrive did not return a valid webhook list.'
  ).data ?? [];

const removeHook = async (
  client: PipedriveClient,
  hookId: number,
  findReplacement?: () => Promise<number | null>
) => {
  try {
    parseWithServiceError(
      z.object({ success: z.literal(true) }),
      await client.deleteWebhook(hookId),
      'Pipedrive did not confirm webhook deletion.'
    );
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;
    // This list covers the connected user and, for OAuth hooks, the verified app.
    if (findReplacement) {
      const current = await findReplacement();
      if (current === hookId) throw error;
      if (current !== null) await removeHook(client, current);
      return;
    }
    if (
      (await listHooks(client)).some(hook => hook.id === hookId && hook.remove_time == null)
    ) {
      throw error;
    }
  }
};

export const dealEvents = triggerGroup(spec, {
  key: 'deal_events',
  name: 'Pipedrive Deal Events',
  description:
    'Receive creation, change, and deletion events for deals visible to the connected Pipedrive user.',
  eventSchema: dealEvent
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken != null) {
          throw pipedriveServiceError('Pipedrive deal targets do not support pagination.');
        }
        try {
          const client = createClient(ctx);
          const { name, ...target } = await resolveTarget(client, ctx.auth);
          await listHooks(client);
          return {
            targets: [
              {
                webhookTargetIdentifier: targetId(target),
                webhookTargetPayload: target,
                name,
                metadata: { companyId: target.companyId, userId: target.userId },
                // Pipedrive evaluates deal visibility with the creating user's permissions.
                targetOwnership: 'single_user'
              }
            ],
            nextPageToken: null
          };
        } catch (error) {
          if (![403, 404].includes(getUpstreamErrorStatus(error) ?? 0)) throw error;
          return { targets: [], nextPageToken: null };
        }
      },
      webhookRegister: async ctx => {
        const client = createClient(ctx);
        const selected = parseWithServiceError(
          targetSchema,
          ctx.input.webhookTargetPayload,
          'The selected Pipedrive company and user are invalid.'
        );
        const current = await resolveTarget(client, ctx.auth);
        if (
          targetId(selected) !== targetId(current) ||
          ctx.input.webhookTargetIdentifier !== targetId(current)
        ) {
          throw pipedriveServiceError(
            'The Pipedrive credentials do not match the selected company and user.'
          );
        }
        const url = parseWithServiceError(
          callbackUrlSchema,
          ctx.input.webhookUrl,
          'A public HTTPS callback URL without credentials is required.'
        );
        const password = randomBytes(32).toString('hex');
        const response = await createProviderHook(client, url, password);
        const hook = createdHook.safeParse(response);
        if (
          !hook.success ||
          !belongsTo(hook.data.data, selected, url) ||
          (hook.data.data.type === 'application' && !selected.oauthClientId)
        ) {
          const id = numericId.safeParse(response?.data?.id);
          if (id.success) await removeHook(client, id.data);
          throw pipedriveServiceError(
            'Pipedrive did not confirm the requested webhook configuration.'
          );
        }
        return scheduledRegistration({
          ...selected,
          webhookId: hook.data.data.id,
          password,
          webhookType: hook.data.data.type,
          callbackUrl: url
        });
      },
      webhookRenew: async ctx => {
        const saved = parseWithServiceError(
          registrationSchema,
          ctx.input.webhookRegistrationPayload,
          'The saved Pipedrive webhook registration is invalid.'
        );
        const selected = parseWithServiceError(
          targetSchema,
          ctx.input.webhookTargetPayload,
          'The selected Pipedrive company and user are invalid.'
        );
        const callbackUrl = parseWithServiceError(
          callbackUrlSchema,
          ctx.input.webhookUrl,
          'A public HTTPS callback URL without credentials is required.'
        );
        const client = createClient(ctx);
        if (
          targetId(saved) !== targetId(selected) ||
          targetId(saved) !== ctx.input.webhookTargetIdentifier ||
          targetId(saved) !== targetId(await resolveTarget(client, ctx.auth)) ||
          (saved.callbackUrl && saved.callbackUrl !== callbackUrl)
        ) {
          throw pipedriveServiceError(
            'The Pipedrive webhook, selected target, callback URL or credentials do not match.'
          );
        }
        return recoverWebhook(
          client,
          { ...saved, callbackUrl },
          reason => ctx.warn(reason),
          id => removeHook(client, id)
        );
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registrationSchema,
          ctx.input.webhookRegistrationPayload,
          'The saved Pipedrive webhook registration is invalid.'
        );
        const client = createClient(ctx);
        if (targetId(await resolveTarget(client, ctx.auth)) !== targetId(saved)) {
          throw pipedriveServiceError(
            'The Pipedrive credentials do not match the webhook company and user.'
          );
        }
        const { callbackUrl } = saved;
        // A replacement may have been created before its renewal result was saved.
        await removeHook(
          client,
          saved.webhookId,
          callbackUrl
            ? () => findOwnedSubscription(client, { ...saved, callbackUrl })
            : undefined
        );
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `pipedrive_webhook_${reason}`;
        if (status === 200) ctx.info(code);
        else ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const registration = registrationSchema.safeParse(webhookRegistrationPayload);
      if (!registration.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST') return reject('method_invalid', 405, { Allow: 'POST' });
      const saved = registration.data;
      // Pipedrive documents HTTP Basic authentication, not body signatures.
      const token = /^Basic ([a-z0-9+/]+={0,2})$/i.exec(
        request.headers.get('authorization') ?? ''
      )?.[1];
      if (
        !token ||
        !timingSafeStringEqual(
          Buffer.from(`${webhookUser}:${saved.password}`).toString('base64'),
          token
        )
      ) {
        return reject('authorization_invalid', 401, {
          'WWW-Authenticate': 'Basic realm="Pipedrive webhook"'
        });
      }
      let raw: unknown;
      try {
        raw = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return reject('json_invalid', 400);
      }
      const envelope = webhookEnvelope.safeParse(raw);
      if (!envelope.success) return reject('envelope_invalid', 400);
      const meta = envelope.data.meta;
      if (
        meta.company_id !== String(saved.companyId) ||
        meta.webhook_id !== String(saved.webhookId) ||
        meta.webhook_owner_id !== String(saved.userId) ||
        meta.type !== saved.webhookType
      ) {
        return reject('target_mismatch', 403);
      }
      const age = Date.now() - Date.parse(meta.timestamp);
      if (age > maxEventAgeMs || age < -allowedFutureSkewMs)
        return reject('timestamp_outside_window', 401);
      if (meta.entity !== 'deal' || !dealAction.safeParse(meta.action).success) {
        return reject('event_unsupported', 200);
      }
      const event = dealEvent.safeParse(envelope.data);
      if (!event.success) return reject('event_invalid', 400);
      return {
        // Automatic subscriptions route this event to its verified user target.
        events: [{ payload: event.data, matchers: [], idempotencyKey: meta.id }],
        response: { status: 200, body: '' }
      };
    }
  })
  // Automatic webhook routing uses the verified registration's subscriptions.
  .routingMatchers(async () => [])
  .build();
