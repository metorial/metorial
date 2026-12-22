import { randomBytes } from 'node:crypto';
import { isServiceError } from '@lowerdeck/error';
import {
  SlateTrigger,
  type SlateWebhookHttpResponseInit,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { huggingFaceApiTokenMethod } from '../auth';
import { HubClient } from '../lib/client';
import { huggingFaceServiceError } from '../lib/errors';
import { spec } from '../spec';

const objectId = z.string().regex(/^[0-9a-f]{24}$/);
const ownerSchema = z.object({
  id: objectId,
  name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/)
});
const registrationSchema = z.object({
  owner: ownerSchema,
  hookId: objectId,
  secret: z.string().regex(/^[a-f0-9]{64}$/)
});
const hookIdentity = z.object({ id: objectId, url: z.string().optional() });
const hookSchema = hookIdentity.extend({
  disabled: z.literal(false),
  hasSecret: z.literal(true),
  watched: z.array(z.object({ type: z.literal('user'), name: z.string() })).length(1),
  domains: z.array(z.enum(['repo', 'discussion'])).length(2)
});
const domains = ['repo', 'discussion'] as const;
const targetId = (id: string) => `huggingface:user:${id}`;
type HubAuth = {
  authMethod?: 'oauth' | typeof huggingFaceApiTokenMethod;
  token: string;
  refreshToken?: string;
  expiresAt?: string;
};
const supportsWebhookAuth = (auth: HubAuth) =>
  // Legacy connections have no marker. Hugging Face documents the hf_oauth_ prefix.
  auth.authMethod !== 'oauth' &&
  auth.refreshToken === undefined &&
  auth.expiresAt === undefined &&
  auth.token.startsWith('hf_') &&
  !auth.token.startsWith('hf_oauth_');
const requireWebhookAuth = (auth: HubAuth) => {
  if (!supportsWebhookAuth(auth))
    throw huggingFaceServiceError(
      'Connect with a Hugging Face User Access Token to manage webhooks.'
    );
};
const upstreamStatus = (error: unknown) =>
  isServiceError(error) ? Number(error.data.upstreamStatus) : undefined;
const listHooks = async (client: HubClient) => {
  const parsed = z.array(hookIdentity).safeParse(await client.listWebhooks());
  if (!parsed.success)
    throw huggingFaceServiceError('The Hub returned an invalid webhook list.');
  return parsed.data;
};
const getOwner = async (client: HubClient) => {
  const owner = ownerSchema.safeParse(await client.whoami());
  if (!owner.success)
    throw huggingFaceServiceError('The Hub returned an invalid user identity.');
  return owner.data;
};
const deleteHook = async (client: HubClient, id: string) => {
  try {
    await client.deleteWebhook(id);
  } catch (error) {
    if (
      upstreamStatus(error) !== 404 ||
      (await listHooks(client)).some(hook => hook.id === id)
    )
      throw error;
  }
};

const repoSchema = z.object({
  id: objectId,
  name: z.string().min(1),
  type: z.string().min(1),
  owner: z.object({ id: objectId }),
  url: z.object({ web: z.url() })
});
const envelope = z.object({
  event: z.object({ scope: z.string(), action: z.string() }),
  webhook: z.object({ id: objectId, version: z.number().int() }),
  repo: repoSchema
});
const ref = z.object({
  ref: z.string().min(1),
  oldSha: z.string().nullable(),
  newSha: z.string().nullable()
});
const file = z.object({
  path: z.string().min(1),
  action: z.enum(['add', 'delete', 'metadata']),
  xetHash: z.string().optional(),
  size: z.number().int().nonnegative().optional(),
  mtime: z.string().optional(),
  mode: z.number().int().optional(),
  contentType: z.string().optional()
});
const discussion = z.object({
  id: objectId,
  num: z.number().int().positive(),
  isPullRequest: z.boolean(),
  title: z.string(),
  status: z.string(),
  url: z.object({ web: z.url() })
});
const comment = z.object({
  id: objectId,
  author: z.object({ id: objectId }),
  hidden: z.boolean(),
  url: z.object({ web: z.url() })
});
const outputBase = z.object({
  deliveryId: z.string(),
  repoId: objectId,
  repoName: z.string(),
  repoType: z.string(),
  repoUrl: z.url()
});
const contentOutput = outputBase.extend({
  scope: z.literal('repo.content'),
  updatedRefs: z.array(ref).optional(),
  updatedFiles: z.array(file).optional(),
  updatedFilesTruncated: z.boolean().optional()
});
const discussionOutput = outputBase.extend({
  scope: z.literal('discussion'),
  action: z.enum(['create', 'update', 'delete']),
  discussion
});
const commentOutput = outputBase.extend({
  scope: z.literal('discussion.comment'),
  action: z.enum(['create', 'update']),
  discussion,
  comment
});
const eventSchema = z.discriminatedUnion('scope', [
  contentOutput,
  discussionOutput,
  commentOutput
]);

export const hubEvents = triggerGroup(spec, {
  key: 'hub_events',
  name: 'Hub Events',
  description:
    'Watch repository content, discussions, and comments in your personal namespace.',
  eventSchema
})
  // Automatic hooks route through the verified target subscription.
  .routingMatchers(async () => [])
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw huggingFaceServiceError(
            'Unexpected Hugging Face webhook discovery page token.'
          );
        if (!supportsWebhookAuth(ctx.auth))
          return { targets: [], nextPageToken: null, isPartial: true };
        const client = new HubClient(ctx.auth);
        const owner = await getOwner(client);
        try {
          await listHooks(client);
        } catch (error) {
          if (upstreamStatus(error) !== 403) throw error;
          ctx.warn('huggingface_webhook_permission_required');
          return { targets: [], nextPageToken: null, isPartial: true };
        }
        return {
          targets: [
            {
              webhookTargetIdentifier: targetId(owner.id),
              webhookTargetPayload: owner,
              targetOwnership: 'single_user',
              name: owner.name,
              metadata: { username: owner.name }
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        requireWebhookAuth(ctx.auth);
        const target = ownerSchema.safeParse(ctx.input.webhookTargetPayload);
        const url = z.url({ protocol: /^https$/ }).safeParse(ctx.input.webhookUrl);
        if (
          !target.success ||
          !url.success ||
          targetId(target.data.id) !== ctx.input.webhookTargetIdentifier
        )
          throw huggingFaceServiceError('Invalid Hugging Face webhook target or HTTPS URL.');
        const client = new HubClient(ctx.auth);
        const owner = await getOwner(client);
        if (owner.id !== target.data.id || owner.name !== target.data.name)
          throw huggingFaceServiceError('The Hugging Face webhook target no longer matches.');
        const existing = new Set((await listHooks(client)).map(hook => hook.id));
        const secret = randomBytes(32).toString('hex');
        const result = await client.createWebhook({
          url: url.data,
          secret,
          watched: [{ type: 'user', name: owner.name }],
          domains: [...domains]
        });
        const parsed = z.object({ webhook: hookSchema }).safeParse(result);
        if (
          !parsed.success ||
          parsed.data.webhook.url !== url.data ||
          parsed.data.webhook.watched[0]?.name !== owner.name ||
          !domains.every(domain => parsed.data.webhook.domains.includes(domain)) ||
          existing.has(parsed.data.webhook.id)
        ) {
          const known = z.object({ webhook: hookIdentity }).safeParse(result);
          if (known.success && !existing.has(known.data.webhook.id)) {
            await deleteHook(client, known.data.webhook.id);
          } else {
            const candidates = (await listHooks(client)).filter(
              hook => hook.url === url.data && !existing.has(hook.id)
            );
            if (candidates.length === 1 && candidates[0])
              await deleteHook(client, candidates[0].id);
          }
          throw huggingFaceServiceError(
            'The Hub did not confirm the requested webhook configuration.'
          );
        }
        return {
          webhookRegistrationIdentifier: parsed.data.webhook.id,
          webhookRegistrationPayload: { owner, hookId: parsed.data.webhook.id, secret }
        };
      },
      webhookUnregister: async ctx => {
        requireWebhookAuth(ctx.auth);
        const saved = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
        if (
          !saved.success ||
          (ctx.input.webhookRegistrationIdentifier &&
            ctx.input.webhookRegistrationIdentifier !== saved.data.hookId)
        )
          throw huggingFaceServiceError('Invalid saved Hugging Face webhook registration.');
        const client = new HubClient(ctx.auth);
        const owner = await getOwner(client);
        if (owner.id !== saved.data.owner.id)
          throw huggingFaceServiceError(
            'The connected user does not own this Hugging Face webhook.'
          );
        await deleteHook(client, saved.data.hookId);
      }
    },
    process: async ctx => {
      const reject = (reason: string, response: SlateWebhookHttpResponseInit) => {
        const code = `huggingface_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, response);
      };
      const saved = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', { status: 500 });
      const { request } = ctx.input;
      if (request.method !== 'POST')
        return reject('method_not_allowed', { status: 405, headers: { allow: 'POST' } });

      // Hub authenticates with a static header, not a signed body or timestamp.
      if (!timingSafeStringEqual(saved.data.secret, request.headers.get('x-webhook-secret')))
        return reject('secret_invalid', { status: 401 });
      const deliveryId = request.headers.get('webhook-id');
      if (!deliveryId || !/^[!-~]{1,256}$/.test(deliveryId) || deliveryId.includes(','))
        return reject('delivery_id_invalid', { status: 400 });
      let raw: unknown;
      try {
        raw = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return reject('body_invalid', { status: 400 });
      }
      const parsed = envelope.safeParse(raw);
      if (!parsed.success) return reject('payload_invalid', { status: 400 });
      const { webhook, repo, event } = parsed.data;
      if (webhook.id !== saved.data.hookId || repo.owner.id !== saved.data.owner.id)
        return reject('target_mismatch', { status: 403 });

      const base = {
        deliveryId,
        repoId: repo.id,
        repoName: repo.name,
        repoType: repo.type,
        repoUrl: repo.url.web
      };
      const mapped = (payload: z.infer<typeof eventSchema>) => ({
        response: { status: 200 },
        events: [
          {
            payload,
            matchers: [],
            idempotencyKey: `huggingface:${webhook.id}:${deliveryId}`
          }
        ]
      });
      if (webhook.version !== 3) return reject('unsupported_version', { status: 200 });
      if (event.scope === 'repo.content' && event.action === 'update') {
        const changes = contentOutput
          .pick({ updatedRefs: true, updatedFiles: true, updatedFilesTruncated: true })
          .safeParse(raw);
        if (!changes.success) return reject('content_invalid', { status: 400 });
        if (!changes.data.updatedRefs?.length && !changes.data.updatedFiles?.length)
          return reject('no_content_changes', { status: 200 });
        return mapped({ ...base, scope: event.scope, ...changes.data });
      }
      if (event.scope === 'discussion' || event.scope === 'discussion.comment') {
        const schema = event.scope === 'discussion' ? discussionOutput : commentOutput;
        const change = schema.safeParse({ ...(raw as object), ...base, ...event });
        if (!change.success) return reject('discussion_invalid', { status: 400 });
        return mapped(change.data);
      }
      return reject('unsupported_event', { status: 200 });
    }
  })
  .build();

const family = <Event extends z.infer<typeof eventSchema>>(
  schema: z.ZodType<Event>,
  key: string,
  name: string,
  type: string
) =>
  SlateTrigger.create(spec, {
    key,
    name,
    description: `Receive ${name.toLowerCase()} events.`
  })
    .authMethods([huggingFaceApiTokenMethod])
    .triggerGroup(hubEvents)
    .input(schema)
    .output(schema)
    .eventAttributes(['repoId', 'repoType'])
    .matches(value => schema.safeParse(value).success)
    .map(async ctx => {
      requireWebhookAuth(ctx.auth);
      return { type, id: ctx.input.deliveryId, output: ctx.input };
    })
    .build();

export const repositoryContentChanged = family(
  contentOutput,
  'repository_content_changed',
  'Repository Content Changed',
  'repository.content_changed'
);
export const discussionChanged = family(
  discussionOutput,
  'discussion_changed',
  'Discussion Changed',
  'discussion.changed'
);
export const discussionCommentChanged = family(
  commentOutput,
  'discussion_comment_changed',
  'Discussion Comment Changed',
  'discussion.comment_changed'
);
