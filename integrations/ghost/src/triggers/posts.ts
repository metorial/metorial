import { createHash, randomBytes } from 'node:crypto';
import { SlateTrigger, skipWebhook, triggerGroup, verifyHmacSignature } from 'slates';
import { z } from 'zod';
import { GhostAdminClient } from '../lib/client';
import { connection, type GhostAuth } from '../lib/connection';
import { invalid } from '../lib/schemas';
import { spec } from '../spec';

const postEvent = z.enum([
  'post.published',
  'post.published.edited',
  'post.unpublished',
  'post.deleted'
]);
const names: Record<z.infer<typeof postEvent>, string> = {
  'post.published': 'Post Published',
  'post.published.edited': 'Published Post Edited',
  'post.unpublished': 'Post Unpublished',
  'post.deleted': 'Post Deleted'
};
const id = z.string().regex(/^[a-f0-9]{24}$/i);
const target = z.object({ site: z.url({ protocol: /^https$/ }), event: postEvent });
const registration = target.extend({
  hookId: id,
  secret: z.string().regex(/^[a-f0-9]{64}$/)
});
const created = z.object({
  id,
  event: postEvent,
  target_url: z.string(),
  api_version: z.string(),
  secret: z.string()
});
const resultId = z.object({ webhooks: z.tuple([created.pick({ id: true })]) });
const result = z.object({ webhooks: z.tuple([created]) });
const post = z.object({
  id,
  title: z.string(),
  slug: z.string(),
  status: z.string(),
  url: z.string().nullish(),
  published_at: z.string().nullish(),
  updated_at: z.string().nullish()
});
const emptySnapshot = z.strictObject({});
const envelope = z.object({
  event: z.string().min(1).optional(),
  post: z.object({ current: z.unknown(), previous: z.unknown() }).optional()
});
const input = z.object({
  event: postEvent,
  site: target.shape.site,
  post,
  deliveryId: z.string()
});
const output = z.object({
  siteUrl: target.shape.site,
  postId: id,
  title: z.string(),
  slug: z.string(),
  status: z.string(),
  url: z.string().nullish(),
  publishedAt: z.string().nullish(),
  updatedAt: z.string().nullish()
});
const identifier = (value: z.infer<typeof target>) =>
  JSON.stringify([value.site, value.event]);
const setup = (ctx: { auth: GhostAuth; config: unknown }) =>
  connection(ctx.auth, ctx.config as { adminDomain?: string });

function clientFor(params: ReturnType<typeof setup>, site: string) {
  if (params.mode !== 'admin_api_key' || site !== params.domain)
    throw invalid('Use the Custom Integration Admin key for this Ghost site.');
  return new GhostAdminClient(params);
}

export const posts = triggerGroup(spec, {
  key: 'posts',
  name: 'Post Events',
  eventSchema: input
})
  .webhook({
    autoRegistration: {
      async webhookTargetList(ctx) {
        if (ctx.input.pageToken !== null)
          throw invalid('Invalid Ghost webhook discovery page token.');
        const params = setup(ctx);
        if (params.mode !== 'admin_api_key') return { targets: [], nextPageToken: null };
        const client = clientFor(params, params.domain);
        const { site } = await client.readSite();
        return {
          targets: postEvent.options.map(event => {
            const value = { site: params.domain, event };
            return {
              webhookTargetIdentifier: identifier(value),
              webhookTargetPayload: value,
              name: `${site.title}: ${names[event]}`,
              metadata: value,
              targetOwnership: 'single_user' as const
            };
          }),
          nextPageToken: null
        };
      },
      async webhookRegister(ctx) {
        const value = target.safeParse(ctx.input.webhookTargetPayload);
        if (!value.success || identifier(value.data) !== ctx.input.webhookTargetIdentifier)
          throw invalid('Invalid Ghost webhook target.');
        const targetUrl = ctx.input.webhookUrl;
        if (!z.url({ protocol: /^https$/ }).safeParse(targetUrl).success)
          throw invalid('Use an HTTPS callback URL for Ghost webhooks.');
        const client = clientFor(setup(ctx), value.data.site);
        await client.readSite();
        const apiVersion = 'v5.0';
        const secret = randomBytes(32).toString('hex');
        const response = await client.createWebhook({
          targetUrl,
          event: value.data.event,
          name: names[value.data.event],
          secret,
          apiVersion
        });
        const verified = result.safeParse(response);
        const hook = verified.data?.webhooks[0];
        if (
          !hook ||
          hook.event !== value.data.event ||
          hook.target_url !== targetUrl ||
          hook.api_version !== apiVersion ||
          hook.secret !== secret
        ) {
          const recover = resultId.safeParse(response);
          if (recover.success) await client.deleteWebhook(recover.data.webhooks[0].id, true);
          throw invalid('Ghost did not confirm the requested webhook.');
        }
        return {
          webhookRegistrationIdentifier: hook.id,
          webhookRegistrationPayload: { ...value.data, hookId: hook.id, secret }
        };
      },
      async webhookUnregister(ctx) {
        const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
        if (!saved.success) throw invalid('Invalid saved Ghost webhook.');
        await clientFor(setup(ctx), saved.data.site).deleteWebhook(saved.data.hookId, true);
      }
    },
    async process(ctx) {
      const { request } = ctx.input;
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn(`ghost_webhook_${reason}`);
        return skipWebhook(`ghost_webhook_${reason}`, { status, headers, body: '' });
      };
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { allow: 'POST' });
      let raw: Buffer;
      try {
        raw = Buffer.from(await request.arrayBuffer());
      } catch {
        return skip('body_unreadable', 400);
      }
      const header = request.headers.get('x-ghost-signature');
      if (!header) return skip('signature_missing', 401);
      const signature = /^sha256=([a-f0-9]{64}),\s*t=(\d{13})$/.exec(header);
      if (!signature) return skip('signature_invalid', 401);
      const [, digest, timestamp] = signature;
      if (Math.abs(Date.now() - Number(timestamp)) > 300_000)
        return skip('timestamp_expired', 401);
      if (
        !verifyHmacSignature({
          secret: saved.data.secret,
          payload: Buffer.concat([raw, Buffer.from(timestamp!)]),
          digest: 'hex',
          signature: digest!
        })
      )
        return skip('signature_invalid', 401);
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('json_invalid', 400);
      }
      const parsed = envelope.safeParse(body);
      if (!parsed.success) return skip('envelope_invalid', 400);
      const event = saved.data.event;
      if (parsed.data.event && parsed.data.event !== event) return skip('event_mismatch', 403);
      // Older senders omit event; the endpoint-specific secret binds site and event.
      // Deleting a post leaves `current` empty, both for post.deleted and for the
      // post.unpublished that precedes it when the post was published:
      // https://github.com/TryGhost/Ghost/blob/main/ghost/core/server/models/post.js
      // https://github.com/TryGhost/Ghost/blob/main/ghost/core/server/services/webhooks/serialize.js
      const { current, previous } = parsed.data.post ?? {};
      const removed =
        current === undefined
          ? event === 'post.deleted'
          : emptySnapshot.safeParse(current).success;
      const snapshot = post.safeParse(removed ? previous : current);
      if (!snapshot.success) return skip('post_invalid', 400);
      const deliveryId = `ghost:${createHash('sha256').update(event).update(raw).update(timestamp!).digest('hex')}`;
      return {
        events: [
          {
            payload: { event, site: saved.data.site, post: snapshot.data, deliveryId },
            matchers: [],
            idempotencyKey: deliveryId
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  // The runtime routes each automatic hook to the corresponding target subscription.
  .routingMatchers(async () => [])
  .build();

export const postTriggers = postEvent.options.map(event =>
  SlateTrigger.create(spec, { key: event.replaceAll('.', '_'), name: names[event] })
    .triggerGroup(posts)
    .input(input)
    .output(output)
    .eventAttributes(['postId', 'status'])
    .matches(payload => input.safeParse(payload).data?.event === event)
    .map(async ({ input }) => ({
      type: input.event,
      id: input.deliveryId,
      output: {
        siteUrl: input.site,
        postId: input.post.id,
        title: input.post.title,
        slug: input.post.slug,
        status: input.post.status,
        url: input.post.url,
        publishedAt: input.post.published_at,
        updatedAt: input.post.updated_at
      }
    }))
    .build()
);
