import { createHash, randomUUID } from 'node:crypto';
import {
  buildApiServiceError,
  createApiServiceError,
  createAuthenticatedAxios,
  getUpstreamErrorStatus,
  parseWithServiceError
} from 'slates';
import { z } from 'zod';

const regionSchema = z.enum(['eu', 'us']);
const targetSchema = z.object({ region: regionSchema, projectId: z.string().min(1) });
const webhookId = z
  .string()
  .min(1)
  .refine(value => value !== '.' && value !== '..');
const signingSecret = z.string().regex(/^whsec_[A-Za-z0-9_-]+$/);
export const registrationSchema = targetSchema.extend({ webhookId, signingSecret });
type Target = z.infer<typeof targetSchema>;
type Auth = { region?: Target['region']; projectId: string; token: string };
const hookIdentity = z.object({ id: webhookId });
const hookSchema = hookIdentity.extend({
  url: z.string(),
  events: z.array(z.string()),
  enabled: z.literal(true),
  description: z.string().nullish(),
  secret: signingSecret
});
const streamConfig = z.object({ channel: z.string().min(1) });
const identifier = (target: Target) => JSON.stringify([target.region, target.projectId]);
const marker = (value: string) =>
  createHash('sha256').update(value).digest('hex').slice(0, 32);

export class GleapWebhookClient {
  private http: ReturnType<typeof createAuthenticatedAxios>;
  private configuredTarget: Target;

  constructor(auth: Auth) {
    this.configuredTarget = { region: auth.region ?? 'eu', projectId: auth.projectId.trim() };
    const token = auth.token.trim();
    if (!token || !this.configuredTarget.projectId || token.startsWith('grk_')) {
      throw createApiServiceError(
        'Reconnect Gleap with a Conversations API key and its project ID.'
      );
    }
    this.http = createAuthenticatedAxios({
      baseURL:
        this.configuredTarget.region === 'us'
          ? 'https://api.us.gleap.ai/v3/s2s'
          : 'https://api.gleap.io/v3/s2s',
      allowAbsoluteUrls: false,
      authHeader: { value: `Bearer ${token}` },
      headers: { 'Gleap-Version': '2026-08-01' },
      timeout: 10_000,
      errorAdapter: error =>
        buildApiServiceError(error, {
          providerLabel: 'Gleap',
          reason: 'gleap_webhook_api_error'
        })
    });
  }

  async resolveTarget(): Promise<Target> {
    const response = await this.http.get('/stream/config');
    const { channel } = parseWithServiceError(
      streamConfig,
      response.data,
      'Invalid Gleap project identity.'
    );
    // The channel name format is undocumented, so only a recognisable other project is rejected.
    // Deliveries are still checked against the signed project ID.
    if (
      channel.startsWith('private-s2s-') &&
      channel !== `private-s2s-${this.configuredTarget.projectId}`
    ) {
      throw createApiServiceError('The Gleap API key belongs to a different project.');
    }
    return this.configuredTarget;
  }

  async createHook(
    url: string,
    events: string[],
    description: string,
    operationId?: string
  ): Promise<unknown> {
    const response = await this.http.post(
      '/webhooks',
      { url, events, description },
      operationId ? { headers: { 'Idempotency-Key': operationId } } : undefined
    );
    return response.data;
  }

  async listHooks() {
    const response = await this.http.get('/webhooks');
    return parseWithServiceError(
      z.array(hookIdentity.extend({ url: z.string(), description: z.string().nullish() })),
      response.data,
      'Invalid Gleap webhook list.'
    );
  }

  async deleteHook(id: string) {
    const reference = parseWithServiceError(webhookId, id, 'Invalid Gleap webhook ID.');
    const response = await this.http.delete(`/webhooks/${encodeURIComponent(reference)}`);
    parseWithServiceError(
      z.object({ success: z.literal(true) }),
      response.data,
      'Gleap did not confirm webhook removal.'
    );
  }
}

export const listTargets = async (auth: Auth, pageToken: string | null) => {
  if (pageToken !== null) throw createApiServiceError('Unexpected Gleap target page token.');
  let target: Target;
  try {
    target = await new GleapWebhookClient(auth).resolveTarget();
  } catch (error) {
    const status = getUpstreamErrorStatus(error);
    if (status === 403 || status === 404) return { targets: [], nextPageToken: null };
    throw error;
  }
  return {
    targets: [
      {
        webhookTargetIdentifier: identifier(target),
        webhookTargetPayload: target,
        name: `Gleap project ${target.projectId} (${target.region.toUpperCase()})`,
        metadata: target,
        targetOwnership: 'multi_user' as const
      }
    ],
    nextPageToken: null
  };
};

const removeConfirmed = async (client: GleapWebhookClient, id: string) => {
  try {
    await client.deleteHook(id);
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;
    if ((await client.listHooks()).some(hook => hook.id === id)) throw error;
  }
};

export const registerHook = async (
  auth: Auth,
  input: {
    webhookTargetIdentifier: string;
    webhookTargetPayload: unknown;
    webhookUrl: string;
    operationId?: string;
  },
  events: string[]
) => {
  const target = parseWithServiceError(
    targetSchema,
    input.webhookTargetPayload,
    'Invalid Gleap webhook target.'
  );
  if (identifier(target) !== input.webhookTargetIdentifier) {
    throw createApiServiceError(
      'The Gleap webhook target identifier does not match the saved target.'
    );
  }
  const url = URL.canParse(input.webhookUrl) ? new URL(input.webhookUrl) : null;
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.hash) {
    throw createApiServiceError('Gleap requires a public HTTPS webhook URL.');
  }
  const client = new GleapWebhookClient(auth);
  if (identifier(await client.resolveTarget()) !== identifier(target)) {
    throw createApiServiceError(
      'The current Gleap connection no longer matches the target project.'
    );
  }

  // The runtime's receiver is registration-specific, but a failed operation gets
  // a new operation ID. Keep the receiver marker stable and the attempt marker distinct.
  const prefix = `Event delivery ${marker(JSON.stringify([identifier(target), url.href]))}:`;
  const description = `${prefix}${marker(input.operationId ?? randomUUID())}`;
  const belongsToReceiver = (
    hook: Awaited<ReturnType<GleapWebhookClient['listHooks']>>[number]
  ) => {
    const savedDescription = hook.description;
    return (
      hook.url === url.href &&
      savedDescription != null &&
      savedDescription.startsWith(prefix) &&
      /^[a-f0-9]{32}$/.test(savedDescription.slice(prefix.length))
    );
  };
  const existing = (await client.listHooks()).filter(belongsToReceiver);
  if (existing.length > 1) {
    throw createApiServiceError('Gleap returned multiple webhooks for this registration URL.');
  }
  const prior = existing[0];
  if (prior && prior.description !== description) {
    // Gleap never returns the secret from list; replace only the exact prior
    // registration when starting a new attempt. Preserve same-attempt idempotent replay.
    await removeConfirmed(client, prior.id);
  }

  const result = await client.createHook(url.href, events, description, input.operationId);
  const hook = hookSchema.safeParse(result);
  const confirmedMarker =
    hook.success &&
    (hook.data.description === description ||
      (await client.listHooks()).some(
        existing =>
          existing.id === hook.data.id &&
          existing.url === url.href &&
          existing.description === description
      ));
  if (
    !hook.success ||
    !confirmedMarker ||
    hook.data.url !== url.href ||
    hook.data.events.length !== events.length ||
    !events.every(event => hook.data.events.includes(event))
  ) {
    const identity = hookIdentity.safeParse(result);
    const candidates = (await client.listHooks()).filter(existing => {
      if (belongsToReceiver(existing) && existing.description === description) return true;
      return (
        identity.success &&
        existing.id === identity.data.id &&
        existing.description === description
      );
    });
    if (candidates.length === 1 && candidates[0]) {
      await removeConfirmed(client, candidates[0].id);
    }
    throw createApiServiceError('Gleap did not return the requested webhook configuration.');
  }
  return {
    webhookRegistrationIdentifier: hook.data.id,
    webhookRegistrationPayload: {
      ...target,
      webhookId: hook.data.id,
      signingSecret: hook.data.secret
    }
  };
};

export const unregisterHook = async (auth: Auth, payload: unknown) => {
  const saved = parseWithServiceError(
    registrationSchema,
    payload,
    'Invalid saved Gleap webhook.'
  );
  const client = new GleapWebhookClient(auth);
  if (identifier(await client.resolveTarget()) !== identifier(saved)) {
    throw createApiServiceError(
      'The current Gleap connection does not match the saved webhook project.'
    );
  }
  await removeConfirmed(client, saved.webhookId);
};
