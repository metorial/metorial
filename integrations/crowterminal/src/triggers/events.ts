import { createHash, randomBytes } from 'node:crypto';
import {
  buildApiServiceError,
  createApiServiceError,
  createAuthenticatedAxios,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { spec } from '../spec';

let origin = 'https://api.crowterminal.com';
let path = '/api/agent/webhooks';
let eventNames = {
  'skill.updated': ['skill_updated', 'Skill Updated'],
  'skill.version_created': ['skill_version_created', 'Skill Version Created'],
  'data.ingested': ['data_ingested', 'Data Ingested'],
  'validation.blocked': ['validation_blocked', 'Validation Blocked'],
  'posting.completed': ['posting_completed', 'Posting Completed'],
  'posting.failed': ['posting_failed', 'Posting Failed']
} as const;
let eventType = z.enum([
  'skill.updated',
  'skill.version_created',
  'data.ingested',
  'validation.blocked',
  'posting.completed',
  'posting.failed'
]);
let id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
let secretSchema = z.string().regex(/^[a-f0-9]{64}$/);
let hookSchema = z.object({
  id,
  url: z.unknown().optional(),
  events: z.unknown().optional(),
  isActive: z.unknown().optional()
});
let verifiedHookSchema = z.object({
  url: z.string(),
  events: z.array(z.string()),
  isActive: z.literal(true)
});
let createResponseSchema = z.object({
  id: z.unknown().optional(),
  webhook: z.unknown().optional(),
  secret: z.unknown().optional(),
  success: z.unknown().optional()
});
let nestedHookIdSchema = z.object({ id });
let listSchema = z.object({
  success: z.literal(true).optional(),
  webhooks: z.array(hookSchema)
});
let targetSchema = z.object({ keyFingerprint: secretSchema });
let registrationSchema = targetSchema.extend({ webhookId: id, secret: secretSchema });
let envelopeSchema = z.object({
  webhookId: id,
  agentId: id,
  event: z.string().min(1),
  timestamp: z.iso.datetime({ offset: true }),
  data: z.record(z.string(), z.unknown())
});
let eventSchema = envelopeSchema.extend({ event: eventType, deliveryId: secretSchema });
let eventOutput = eventSchema.omit({ webhookId: true, deliveryId: true });

let isHosted = (baseUrl?: string) => {
  if (!baseUrl) return true;
  let url = new URL(baseUrl);
  return url.protocol === 'https:' && url.origin === origin && !url.username && !url.password;
};
let digest = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');
let targetId = (fingerprint: string) => `crowterminal-agent:${fingerprint}`;

export class CrowWebhookClient {
  private http;

  constructor(token: string) {
    this.http = createAuthenticatedAxios({
      baseURL: origin,
      allowAbsoluteUrls: false,
      maxRedirects: 0,
      authHeader: { value: `Bearer ${token}` },
      errorAdapter: error =>
        buildApiServiceError(error, {
          providerLabel: 'CrowTerminal',
          reason: 'crowterminal_webhook_api_error'
        })
    });
  }

  async list() {
    let response = await this.http.get(path);
    return parseWithServiceError(
      listSchema,
      response.data,
      'CrowTerminal returned an invalid webhook list.'
    ).webhooks;
  }

  async create(url: string, secret: string): Promise<unknown> {
    return (await this.http.post(path, { url, events: eventType.options, secret })).data;
  }

  async delete(webhookId: string) {
    let response = await this.http.delete(`${path}/${encodeURIComponent(webhookId)}`);
    if (response.data?.success === false) {
      throw createApiServiceError('CrowTerminal could not delete the webhook.');
    }
  }
}

let validSetupUrl = (value: string) =>
  z
    .url({ protocol: /^https$/ })
    .refine(url => {
      let parsed = new URL(url);
      return !parsed.username && !parsed.password && !parsed.hash;
    })
    .safeParse(value).success;

let removeCreatedHook = async (client: CrowWebhookClient, webhookId: string) => {
  try {
    await client.delete(webhookId);
  } catch (error) {
    if (
      getUpstreamErrorStatus(error) !== 404 ||
      (await client.list()).some(hook => hook.id === webhookId)
    )
      throw error;
  }
};

export let events = triggerGroup(spec, {
  key: 'agent_events',
  name: 'CrowTerminal Agent Events',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ({ input, auth, config }) => {
        if (input.pageToken != null) {
          throw createApiServiceError(
            'CrowTerminal webhook discovery does not support page tokens.'
          );
        }
        if (!isHosted(config.baseUrl)) return { targets: [], nextPageToken: null };
        let client = new CrowWebhookClient(auth.token);
        try {
          await client.list();
        } catch (error) {
          let status = getUpstreamErrorStatus(error);
          if (status === 403 || status === 404) {
            return { targets: [], nextPageToken: null };
          }
          throw error;
        }
        let keyFingerprint = digest(auth.token);
        return {
          targets: [
            {
              webhookTargetIdentifier: targetId(keyFingerprint),
              webhookTargetPayload: { keyFingerprint },
              targetOwnership: 'single_user' as const,
              name: 'CrowTerminal Agent',
              metadata: {}
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ({ input, auth, config }) => {
        let { keyFingerprint } = parseWithServiceError(
          targetSchema,
          input.webhookTargetPayload,
          'The CrowTerminal agent target is invalid.'
        );
        if (
          !isHosted(config.baseUrl) ||
          keyFingerprint !== digest(auth.token) ||
          input.webhookTargetIdentifier !== targetId(keyFingerprint)
        ) {
          throw createApiServiceError(
            'The selected CrowTerminal agent credential has changed.'
          );
        }
        if (!validSetupUrl(input.webhookUrl)) {
          throw createApiServiceError('CrowTerminal requires a valid HTTPS webhook URL.');
        }
        let secret = randomBytes(32).toString('hex');
        let client = new CrowWebhookClient(auth.token);
        let before = new Set((await client.list()).map(hook => hook.id));
        let returnedIds = new Set<string>();
        let after: Awaited<ReturnType<CrowWebhookClient['list']>> | undefined;
        try {
          let issued = parseWithServiceError(
            createResponseSchema,
            await client.create(input.webhookUrl, secret),
            'CrowTerminal returned an invalid webhook response.'
          );
          let flat = id.safeParse(issued.id);
          let nested = nestedHookIdSchema.safeParse(issued.webhook);
          if (flat.success) returnedIds.add(flat.data);
          if (nested.success) returnedIds.add(nested.data.id);
          let [webhookId] = returnedIds;
          let returnedSecret = secretSchema.safeParse(issued.secret);
          if (
            !webhookId ||
            returnedIds.size !== 1 ||
            before.has(webhookId) ||
            (issued.success !== undefined && issued.success !== true) ||
            !returnedSecret.success ||
            !timingSafeStringEqual(secret, returnedSecret.data)
          ) {
            throw createApiServiceError(
              'CrowTerminal did not confirm the new webhook ID and secret.'
            );
          }
          after = await client.list();
          let registered = verifiedHookSchema.safeParse(
            after.find(hook => hook.id === webhookId)
          );
          let listedEvents = new Set(registered.success ? registered.data.events : []);
          if (
            !registered.success ||
            registered.data.url !== input.webhookUrl ||
            registered.data.events.length !== eventType.options.length ||
            !eventType.options.every(type => listedEvents.has(type)) ||
            after.some(
              hook =>
                hook.id !== webhookId && !before.has(hook.id) && hook.url === input.webhookUrl
            )
          ) {
            throw createApiServiceError('CrowTerminal did not confirm the requested webhook.');
          }
          return {
            webhookRegistrationIdentifier: webhookId,
            webhookRegistrationPayload: { webhookId, secret, keyFingerprint }
          };
        } catch (error) {
          let cleanup = new Set<string>();
          let [reportedId] = returnedIds;
          if (returnedIds.size === 1 && reportedId && !before.has(reportedId)) {
            cleanup.add(reportedId);
          }
          let cleanupError: unknown;
          if (!after) {
            try {
              after = await client.list();
            } catch (failure) {
              if (!cleanup.size) cleanupError = failure;
            }
          }
          // A lost create response has no ID; recover only new hooks on this exact callback URL.
          for (let hook of after ?? []) {
            if (!before.has(hook.id) && hook.url === input.webhookUrl) cleanup.add(hook.id);
          }
          let notRemoved: string[] = [];
          for (let webhookId of cleanup) {
            try {
              await removeCreatedHook(client, webhookId);
            } catch (failure) {
              notRemoved.push(webhookId);
              cleanupError ??= failure;
            }
          }
          if (cleanupError) {
            let detail = notRemoved.length ? ` for webhook IDs ${notRemoved.join(', ')}` : '';
            throw createApiServiceError(
              `CrowTerminal webhook creation failed and cleanup could not be confirmed${detail}.`,
              { reason: 'crowterminal_webhook_create_cleanup_failed', parent: cleanupError }
            );
          }
          throw error;
        }
      },
      webhookUnregister: async ({ input, auth, config }) => {
        let { webhookId, keyFingerprint } = parseWithServiceError(
          registrationSchema,
          input.webhookRegistrationPayload,
          'The saved CrowTerminal webhook registration is invalid.'
        );
        let isRegistrationKey = keyFingerprint === digest(auth.token);
        if (!isRegistrationKey && !isHosted(config.baseUrl)) {
          throw createApiServiceError(
            'A credential for hosted CrowTerminal is required to remove this webhook.'
          );
        }
        let client = new CrowWebhookClient(auth.token);
        let registered = (await client.list()).some(hook => hook.id === webhookId);
        if (!registered) {
          if (isRegistrationKey) return;
          throw createApiServiceError(
            'The current CrowTerminal credential could not confirm webhook removal.'
          );
        }
        await removeCreatedHook(client, webhookId);
      }
    },
    process: async ctx => {
      let registration = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
      let reject = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn({
          reason: `crowterminal_webhook_${reason}`,
          message: `CrowTerminal delivery ignored (${reason}).`
        });
        return skipWebhook(`crowterminal_webhook_${reason}`, { status, headers, body: '' });
      };
      if (!registration.success) return reject('registration_invalid', 500);
      let request = ctx.input.request;
      if (request.method !== 'POST') return reject('method_invalid', 405, { Allow: 'POST' });
      let signature = request.headers.get('x-crowterminal-signature');
      if (!signature || !/^sha256=[a-f0-9]{64}$/.test(signature))
        return reject('signature_invalid', 401);
      let bytes: Uint8Array;
      try {
        bytes = new Uint8Array(await request.arrayBuffer());
      } catch {
        return reject('body_invalid', 400);
      }
      if (
        !verifyHmacSignature({
          secret: registration.data.secret,
          signature,
          payload: bytes,
          digest: 'hex',
          prefix: 'sha256='
        })
      )
        return reject('signature_invalid', 401);

      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      } catch {
        return reject('body_invalid', 400);
      }
      let envelope = envelopeSchema.safeParse(body);
      if (!envelope.success) return reject('payload_invalid', 400);
      if (envelope.data.webhookId !== registration.data.webhookId)
        return reject('target_mismatch', 403);
      let type = eventType.safeParse(envelope.data.event);
      if (!type.success) return reject('event_unsupported', 200);
      let deliveryId = digest(bytes);
      return {
        events: [
          {
            payload: { ...envelope.data, event: type.data, deliveryId },
            matchers: [],
            idempotencyKey: deliveryId
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  // Automatic webhook delivery is routed through the webhook subscription.
  .routingMatchers(async () => [])
  .build();

export let agentTriggers = eventType.options.map(type => {
  let [key, name] = eventNames[type];
  return SlateTrigger.create(spec, { key, name })
    .triggerGroup(events)
    .input(eventSchema)
    .output(eventOutput)
    .eventAttributes(['agentId', 'event'])
    .matches(payload => {
      let parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.event === type;
    })
    .map(async ({ input }) => {
      let { webhookId: _webhookId, deliveryId, ...output } = input;
      return { type, id: deliveryId, output };
    })
    .build();
});
