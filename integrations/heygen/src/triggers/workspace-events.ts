import { createHash } from 'node:crypto';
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
import { type HeyGenAuth, HeyGenClient } from '../lib/client';
import { spec } from '../spec';

const families = [
  ['avatar_video', 'Avatar Video', ['success', 'fail']],
  ['avatar_video_gif', 'Avatar Video GIF', ['success', 'fail']],
  ['avatar_video_caption', 'Avatar Video Captions', ['success', 'fail']],
  [
    'video_translate',
    'Video Translation',
    ['success', 'fail', 'preflight.validation_failed', 'preflight.download_failed']
  ],
  ['video_agent', 'Video Agent', ['success', 'fail']],
  ['personalized_video', 'Personalized Video', []],
  ['instant_avatar', 'Digital Twin', ['success', 'fail']],
  ['photo_avatar_generation', 'Photo Avatar Generation', ['success', 'fail']],
  ['photo_avatar_train', 'Photo Avatar Training', ['success', 'fail']],
  ['photo_avatar_add_motion', 'Photo Avatar Motion', ['success', 'fail']],
  ['proofread_creation', 'Proofread Creation', ['success', 'fail']],
  ['live_avatar', 'Live Avatar', ['success', 'fail']],
  ['hyperframes_video', 'HyperFrames Video', ['success', 'fail']],
  ['ai_clipping', 'AI Clipping', ['success', 'fail']],
  ['filler_word_removal', 'Filler Word Removal', ['success', 'fail']],
  ['batch', 'Video Batch', ['finished']],
  ['video_generation', 'Video Generation', ['success', 'fail']],
  ['video_delivery', 'Video File Delivery', ['success', 'fail']],
  ['podcast', 'Podcast', ['success', 'fail']]
] as const;
const eventNames = (family: string, suffixes: readonly string[]) =>
  suffixes.length ? suffixes.map(suffix => `${family}.${suffix}`) : [family];
const supported = families.flatMap(([family, , suffixes]) => eventNames(family, suffixes));
const selected = new Set(supported);
const nonempty = z.string().min(1).max(255);
const endpointId = z.string().regex(/^[A-Za-z0-9_-]{1,200}$/);
const eventId = z.string().regex(/^[A-Za-z0-9_-]{1,200}$/);
const target = z.object({ keyIdentity: nonempty });
const httpsUrl = z.url({ protocol: /^https$/ }).refine(value => {
  const parsed = new URL(value);
  return !parsed.username && !parsed.password && !parsed.hash;
});
const registration = target.extend({
  endpointId,
  url: httpsUrl,
  secret: nonempty
});
const hook = z.object({
  endpoint_id: endpointId,
  url: z.string(),
  events: z.array(z.string()).nullable(),
  status: z.string()
});
const hookPage = z.object({
  data: z.array(hook),
  has_more: z.boolean(),
  next_token: z.string().min(1).nullish()
});
const envelope = z.object({ event_type: z.string().min(1) });
const eventBody = envelope.extend({ event_data: z.record(z.string(), z.unknown()) });
const output = z.object({
  eventId,
  eventType: z.string().min(1),
  resourceId: z.string().min(1).optional(),
  eventData: z.record(z.string(), z.unknown())
});
const failure = (message: string) =>
  createApiServiceError(message, { reason: 'heygen_webhook_error' });
const usesOauth = (auth: HeyGenAuth) =>
  auth.authType === 'oauth' || (!auth.authType && !!auth.refreshToken);
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const identify = async (client: HeyGenClient, auth: HeyGenAuth) => {
  const key = await client.getWebhookKey();
  return {
    keyIdentity: key.key_id ? `key:${key.key_id}` : `legacy:${hash(auth.token)}`,
    mayRegister:
      key.scope_mode === 'full' ||
      key.scopes.includes('*:*') ||
      key.scopes.includes('webhooks:write')
  };
};
const matchesConfig = (entry: z.infer<typeof hook>, url: string) =>
  entry.url === url &&
  entry.status === 'enabled' &&
  entry.events?.length === selected.size &&
  new Set(entry.events).size === selected.size &&
  entry.events.every(event => selected.has(event));

async function findEndpoint(client: HeyGenClient, id: string) {
  const seen = new Set<string>();
  let token: string | undefined;
  for (let page = 0; page < 10; page++) {
    const response = parseWithServiceError(
      hookPage,
      await client.listWebhookEndpoints(token),
      'HeyGen returned an invalid webhook endpoint list.'
    );
    const found = response.data.find(entry => entry.endpoint_id === id);
    if (found) return found;
    if (!response.has_more && !response.next_token) return null;
    if (!response.next_token)
      throw failure('HeyGen did not return the next webhook list cursor.');
    assertNewPageToken(seen, response.next_token, () =>
      failure('HeyGen repeated a webhook list cursor.')
    );
    token = response.next_token;
  }
  throw failure('The HeyGen webhook endpoint list exceeded its lookup limit.');
}

export const workspaceEvents = triggerGroup(spec, {
  key: 'workspace_events',
  name: 'Workspace Events',
  description: 'Receive signed HeyGen creation, translation, and processing events.',
  eventSchema: output
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken != null)
          throw failure('HeyGen webhook target listing does not accept a page token.');
        if (usesOauth(ctx.auth)) return { targets: [], nextPageToken: null };
        const client = new HeyGenClient(ctx.auth);
        const key = await identify(client, ctx.auth);
        return {
          targets: key.mayRegister
            ? [
                {
                  webhookTargetIdentifier: key.keyIdentity,
                  name: 'HeyGen Workspace',
                  metadata: {},
                  webhookTargetPayload: { keyIdentity: key.keyIdentity },
                  targetOwnership: 'single_user' as const
                }
              ]
            : [],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        if (usesOauth(ctx.auth))
          throw failure('Connect a HeyGen API key with webhook write permission.');
        const expected = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'The HeyGen webhook target is invalid.'
        );
        const url = parseWithServiceError(
          httpsUrl,
          ctx.input.webhookUrl,
          'Use an HTTPS URL for the HeyGen webhook.'
        );
        const client = new HeyGenClient(ctx.auth);
        const key = await identify(client, ctx.auth);
        if (
          !key.mayRegister ||
          key.keyIdentity !== expected.keyIdentity ||
          key.keyIdentity !== ctx.input.webhookTargetIdentifier
        ) {
          throw failure(
            'The connected HeyGen API key no longer matches the webhook target or lacks webhook write permission.'
          );
        }
        // The hub preserves the receive URL across failed attempts but assigns
        // a fresh operationId. Successful teardown releases the URL. HeyGen
        // replays the original response (including its secret) for 24 hours.
        const response = await client.createWebhookEndpoint(url, supported, hash(url));
        const createdId = parseWithServiceError(
          z.object({ data: z.object({ endpoint_id: endpointId }) }),
          response,
          'HeyGen did not return the ID needed to verify or remove the new webhook.'
        ).data.endpoint_id;
        // A replay can refer to an endpoint that no longer exists. Readback
        // failures are retryable and are not proof that we should delete it.
        const readback = await findEndpoint(client, createdId);
        if (!readback || readback.url !== url) {
          throw failure('The HeyGen webhook could not be verified at the requested URL.');
        }
        try {
          const created = parseWithServiceError(
            z.object({ data: hook.extend({ secret: nonempty }) }),
            response,
            'HeyGen did not return the complete webhook configuration.'
          ).data;
          if (!matchesConfig(created, url))
            throw failure('HeyGen created a webhook with unexpected configuration.');
          if (!matchesConfig(readback, url))
            throw failure('The saved HeyGen webhook configuration could not be verified.');
          return {
            webhookRegistrationIdentifier: createdId,
            webhookRegistrationPayload: {
              endpointId: createdId,
              url,
              keyIdentity: key.keyIdentity,
              secret: created.secret
            }
          };
        } catch (issue) {
          try {
            await client.deleteWebhookEndpoint(createdId);
          } catch {
            ctx.warn({
              message: 'heygen_webhook_creation_rollback_failed',
              endpointId: createdId
            });
            throw failure(
              `The new HeyGen webhook could not be verified or removed. Check endpoint ${createdId} in HeyGen.`
            );
          }
          throw issue;
        }
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'The saved HeyGen webhook registration is invalid.'
        );
        if (usesOauth(ctx.auth))
          throw failure('A HeyGen API key is required to remove this webhook.');
        const client = new HeyGenClient(ctx.auth);
        const key = await identify(client, ctx.auth);
        // A different key may clean up only if the authenticated API shows it
        // the exact saved endpoint. Its empty list cannot prove removal.
        const current = await findEndpoint(client, saved.endpointId);
        if (!current) {
          if (key.keyIdentity === saved.keyIdentity) return;
          throw failure('This HeyGen API key cannot confirm removal of the webhook.');
        }
        if (current.url !== saved.url)
          throw failure('The HeyGen endpoint URL no longer matches this registration.');
        try {
          await client.deleteWebhookEndpoint(saved.endpointId);
        } catch (error) {
          if (
            getUpstreamErrorStatus(error) !== 404 ||
            (await findEndpoint(client, saved.endpointId))
          )
            throw error;
        }
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `heygen_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_not_allowed', 405, { Allow: 'POST' });
      const signature = request.headers.get('signature');
      if (!signature) return skip('signature_missing', 400);
      if (!/^[a-f0-9]{64}$/i.test(signature)) return skip('signature_invalid', 401);
      let raw: Uint8Array;
      try {
        raw = new Uint8Array(await request.arrayBuffer());
      } catch {
        return skip('body_invalid', 400);
      }
      // The raw-body signature authenticates the endpoint. HeyGen does not
      // send a signed timestamp or an endpoint/workspace ID.
      if (
        !verifyHmacSignature({
          secret: saved.data.secret,
          payload: raw,
          digest: 'hex',
          signature: signature.toLowerCase()
        })
      ) {
        return skip('signature_invalid', 401);
      }
      const id = eventId.safeParse(request.headers.get('x-heygen-event-id'));
      if (!id.success) return skip('event_id_invalid', 400);
      let json: unknown;
      try {
        json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('json_invalid', 400);
      }
      const base = envelope.safeParse(json);
      if (!base.success) return skip('envelope_invalid', 400);
      if (!selected.has(base.data.event_type)) return skip('event_unsupported', 200);
      const body = eventBody.safeParse(json);
      if (!body.success) return skip('envelope_invalid', 400);
      const data = body.data.event_data;
      const resourceId = [
        'video_translation_id',
        'session_id',
        'look_id',
        'render_id',
        'job_id',
        'filler_word_removal_id',
        'batch_id',
        'video_id'
      ]
        .map(field => data[field])
        .find(value => typeof value === 'string' && value.length > 0) as string | undefined;
      return {
        // Automatic subscriptions route this separately from matchers.
        events: [
          {
            matchers: [],
            idempotencyKey: id.data,
            payload: {
              eventId: id.data,
              eventType: body.data.event_type,
              resourceId,
              eventData: data
            }
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => []) // Automatic subscriptions route by the registered target.
  .build();

export const workspaceTriggers = families.map(([family, name, suffixes]) => {
  const events = new Set(eventNames(family, suffixes));
  return SlateTrigger.create(spec, {
    key: `${family}_event`,
    name: `${name} Event`,
    description: `Receive HeyGen ${name.toLowerCase()} events.`
  })
    .triggerGroup(workspaceEvents)
    .input(output)
    .output(output)
    .eventAttributes(['resourceId', 'eventType'])
    .matches(value => {
      const parsed = output.safeParse(value);
      return parsed.success && events.has(parsed.data.eventType);
    })
    .map(async ctx => ({
      type: ctx.input.eventType,
      id: ctx.input.eventId,
      output: ctx.input
    }))
    .build();
});
