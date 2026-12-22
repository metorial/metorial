import { randomUUID } from 'node:crypto';
import { createApiServiceError, getUpstreamErrorStatus, rememberPageToken } from 'slates';
import { z } from 'zod';
import type { ExaClient } from '../lib/client';
import { requireValue } from '../lib/contracts';
import { webhookIdSchema, webhookSchema } from '../lib/models';
import { subscribedEvents } from './event-schemas';

const targetSchema = z.object({ teamId: z.string().min(1) });
const endpointSchema = z.url({ protocol: /^https$/ }).refine(value => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return !url.username && !url.password && !url.hash;
});
export const registrationSchema = targetSchema.extend({
  webhookId: webhookIdSchema,
  webhookUrl: endpointSchema,
  signingSecret: z.string().min(1)
});

const targetIdentifier = (teamId: string) => `team:${teamId}`;
const attemptKey = 'websets_callback_attempt';
type Webhook = z.infer<typeof webhookSchema>;
const matchesEvents = (hook: Webhook) =>
  hook.events.length === subscribedEvents.length &&
  new Set(hook.events).size === subscribedEvents.length &&
  subscribedEvents.every(event => hook.events.includes(event));

export async function listTargets(client: ExaClient, token: unknown) {
  requireValue(token === null, 'Exa team discovery does not accept a continuation token.');
  try {
    const team = await client.getTeamInfo();
    return {
      targets: [
        {
          webhookTargetIdentifier: targetIdentifier(team.id),
          name: team.name || 'Exa team',
          metadata: { teamId: team.id },
          webhookTargetPayload: { teamId: team.id },
          targetOwnership: 'multi_user' as const
        }
      ],
      nextPageToken: null
    };
  } catch (error) {
    if ([403, 404].includes(getUpstreamErrorStatus(error) ?? 0))
      return { targets: [], nextPageToken: null };
    throw error;
  }
}

export async function register(
  client: ExaClient,
  input: {
    webhookTargetIdentifier: string;
    webhookTargetPayload: unknown;
    webhookUrl: string;
  }
) {
  const target = targetSchema.safeParse(input.webhookTargetPayload);
  const endpoint = endpointSchema.safeParse(input.webhookUrl);
  requireValue(
    target.success && targetIdentifier(target.data.teamId) === input.webhookTargetIdentifier,
    'Invalid Exa webhook target.'
  );
  requireValue(endpoint.success, 'Exa webhook delivery requires an HTTPS URL.');
  requireValue(
    (await client.getTeamInfo()).id === target.data.teamId,
    'The Exa API key no longer belongs to the discovered team.'
  );

  const receiver = endpoint.data;
  const attempt = randomUUID();
  const owns = (hook: Webhook) =>
    hook.url === receiver && hook.metadata?.[attemptKey] === attempt;
  // An existing hook for this URL might already be tracked, or might be from
  // an earlier failed operation whose secret cannot be recovered. Neither is
  // safe to delete or replace on the evidence available to this call.
  requireValue(
    !(await listActiveHooks(client)).some(hook => hook.url === receiver),
    'An active Exa webhook already uses this receive URL. Confirm its ownership before retrying.'
  );
  try {
    const created = await client.createWebhook({
      url: receiver,
      events: subscribedEvents,
      metadata: { [attemptKey]: attempt }
    });
    const receipt = webhookSchema.safeParse(created);
    const current = await client.getWebhook(created.id);
    requireValue(
      receipt.success &&
        receipt.data.secret &&
        receipt.data.status === 'active' &&
        owns(receipt.data) &&
        matchesEvents(receipt.data) &&
        current.id === created.id &&
        current.status === 'active' &&
        owns(current) &&
        matchesEvents(current),
      'Exa did not activate the webhook with the requested endpoint and event types.'
    );
    return {
      webhookRegistrationIdentifier: created.id,
      webhookRegistrationPayload: {
        ...target.data,
        webhookId: created.id,
        webhookUrl: receiver,
        signingSecret: receipt.data.secret
      }
    };
  } catch (error) {
    // Nothing from this freshly marked attempt has been returned to the
    // runtime. Only a positive match in a complete authorized list plus an
    // exact readback can prove which untracked hook is safe to remove.
    const active = await listActiveHooks(client);
    const matches = active.filter(owns);
    requireValue(
      matches.length <= 1,
      'Exa reported multiple webhooks for the same setup attempt. No webhook was removed.'
    );
    const candidate = matches[0];
    if (!candidate) {
      throw createApiServiceError(
        'Exa webhook setup failed. No active webhook from this attempt could be verified and none was removed.',
        { reason: 'exa_webhook_setup_unconfirmed', parent: error }
      );
    }
    const current = await client.getWebhook(candidate.id);
    requireValue(
      current.id === candidate.id && current.status === 'active' && owns(current),
      'Exa webhook ownership could not be confirmed. No webhook was removed.'
    );
    requireValue(
      await deactivate(client, candidate.id),
      'Exa webhook setup failed and deactivation could not be confirmed.'
    );
    throw error;
  }
}

async function listActiveHooks(client: ExaClient): Promise<Webhook[]> {
  const seenCursors = new Set<string>();
  const hooksById = new Map<string, Webhook>();
  let cursor: string | undefined;
  for (let page = 0; page < 10; page++) {
    const hooks = await client.listWebhooks(cursor);
    requireValue(hooks.data.length <= 200, 'Exa returned more than 200 hooks in a list page.');
    for (const hook of hooks.data) {
      requireValue(
        hook.status === 'active' && !hooksById.has(hook.id),
        'Exa returned an inactive or repeated hook in its active webhook list.'
      );
      hooksById.set(hook.id, hook);
    }
    if (!hooks.hasMore) {
      requireValue(!hooks.nextCursor, 'Exa returned a cursor for a completed webhook list.');
      return [...hooksById.values()];
    }
    requireValue(hooks.nextCursor, 'Exa webhook list omitted its continuation cursor.');
    requireValue(
      rememberPageToken(seenCursors, hooks.nextCursor),
      'Exa webhook list repeated a cursor.'
    );
    cursor = hooks.nextCursor;
  }
  throw createApiServiceError(
    'Exa active webhook inventory exceeded ten pages; no absence was assumed.'
  );
}

async function absentFromActiveHooks(client: ExaClient, webhookId: string) {
  return !(await listActiveHooks(client)).some(hook => hook.id === webhookId);
}

async function deactivate(client: ExaClient, webhookId: string) {
  try {
    const deleted = await client.deleteWebhook(webhookId);
    return deleted.id === webhookId && deleted.status === 'inactive';
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;
    return absentFromActiveHooks(client, webhookId);
  }
}

export async function unregister(client: ExaClient, payload: unknown) {
  const saved = registrationSchema.safeParse(payload);
  requireValue(saved.success, 'Exa webhook registration is invalid.');
  const { teamId, webhookId, webhookUrl } = saved.data;
  requireValue(
    (await client.getTeamInfo()).id === teamId,
    'The Exa API key does not belong to this webhook’s team.'
  );
  try {
    const hook = await client.getWebhook(webhookId);
    requireValue(
      hook.id === webhookId && hook.url === webhookUrl,
      'Exa returned a different webhook or endpoint; it was not removed.'
    );
    if (hook.status === 'inactive') return;
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;
    requireValue(
      await absentFromActiveHooks(client, webhookId),
      'Exa webhook absence could not be confirmed.'
    );
    return;
  }
  requireValue(
    await deactivate(client, webhookId),
    'Exa webhook deactivation could not be confirmed.'
  );
}
