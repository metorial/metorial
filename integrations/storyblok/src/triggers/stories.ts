import { createHash, randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  SlateTrigger,
  type SlateWebhookTarget,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { type ManagementAuth, StoryblokClient } from '../lib/client';
import { spec } from '../spec';

const actions = {
  published: 'Story Published',
  unpublished: 'Story Unpublished',
  deleted: 'Story Deleted',
  moved: 'Story Moved'
} as const;
const action = z.enum(['published', 'unpublished', 'deleted', 'moved']);
const numberId = z.number().int().positive();
const target = z.object({
  region: z.enum(['eu', 'us', 'ca', 'ap', 'cn']),
  spaceId: numberId
});
const registration = target.extend({
  endpointId: numberId,
  secret: z.string().regex(/^[a-f0-9]{64}$/)
});
const created = z.object({
  id: numberId,
  space_id: numberId,
  endpoint: z.string(),
  actions: z.array(z.string()),
  activated: z.literal(true),
  secret: z.string()
});
const envelope = z.object({
  action: z.string().trim().min(1),
  space_id: numberId,
  text: z.string()
});
const input = envelope.extend({
  action,
  story_id: numberId,
  story_uuid: z.string().min(1),
  full_slug: z.string(),
  old_full_slug: z.string().optional(),
  deliveryId: z.string()
});
const output = z.object({
  spaceId: numberId,
  storyId: numberId,
  storyUuid: z.string(),
  fullSlug: z.string(),
  oldFullSlug: z.string().optional()
});
const subscriptions = Object.keys(actions).map(key => `story.${key}`);
const hasSubscriptions = (actions: string[]) =>
  actions.length === subscriptions.length &&
  subscriptions.every(event => actions.includes(event));
const identifier = (value: z.infer<typeof target>) => `${value.region}:${value.spaceId}`;
const failure = (message: string) =>
  createApiServiceError(message, { reason: 'storyblok_webhook_lifecycle' });

function clientFor(auth: ManagementAuth, value: z.infer<typeof target>) {
  if (
    auth.region !== value.region ||
    (auth.mode === 'oauth' && auth.spaceId !== String(value.spaceId))
  )
    throw failure('This connection does not match the saved Storyblok region or space.');
  return new StoryblokClient({ ...auth, spaceId: String(value.spaceId) });
}

async function remove(client: StoryblokClient, endpointId: number) {
  try {
    await client.deleteWebhookEndpoint(endpointId);
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;
    const hooks = await client.listWebhookEndpoints();
    if (hooks.some(hook => hook.id === endpointId && !hook.deleted_at)) throw error;
  }
}

const ack = { status: 200, headers: { 'content-type': 'application/json' }, body: '{}' };

export const stories = triggerGroup(spec, {
  key: 'stories',
  name: 'Story Events',
  description: 'Get notified when stories are published, unpublished, deleted, or moved.',
  eventSchema: input
})
  .webhook({
    autoRegistration: {
      async webhookTargetList(ctx) {
        const page = z
          .object({ after: numberId, checked: z.number().int().min(1).max(100) })
          .safeParse(ctx.input.pageToken);
        if (ctx.input.pageToken !== null && !page.success)
          throw failure('Invalid Storyblok webhook discovery page token.');
        const after = page.success ? page.data.after : 0;
        const checked = page.success ? page.data.checked : 0;
        const region = target.shape.region.safeParse(ctx.auth.region);
        if (!region.success) throw failure('Reconnect to a supported Storyblok region.');
        const spaces = await new StoryblokClient(ctx.auth).listWebhookSpaces();
        const remaining = Array.from(new Map(spaces.map(space => [space.id, space])).values())
          .filter(space => space.id > after && space.plan?.toLowerCase() !== 'free')
          .sort((a, b) => a.id - b.id);
        const batch = remaining.slice(0, Math.min(20, 100 - checked));
        const targets: SlateWebhookTarget[] = [];
        for (const space of batch) {
          const value = { spaceId: space.id, region: region.data };
          try {
            await clientFor(ctx.auth, value).listWebhookEndpoints();
          } catch (error) {
            if ([403, 404].includes(getUpstreamErrorStatus(error) ?? 0)) continue;
            throw error;
          }
          targets.push({
            webhookTargetIdentifier: identifier(value),
            webhookTargetPayload: value,
            name: space.name,
            metadata: value,
            targetOwnership: 'multi_user' as const
          });
        }
        const total = checked + batch.length;
        const last = batch.at(-1);
        const hasMore = remaining.length > batch.length;
        const isPartial = hasMore && total >= 100;
        if (isPartial)
          ctx.warn('Storyblok webhook discovery reached its per-scan space limit.');
        return {
          targets,
          isPartial,
          nextPageToken:
            hasMore && last && !isPartial ? { after: last.id, checked: total } : null
        };
      },
      async webhookRegister(ctx) {
        const parsed = target.safeParse(ctx.input.webhookTargetPayload);
        if (!parsed.success || ctx.input.webhookTargetIdentifier !== identifier(parsed.data))
          throw failure('Invalid Storyblok webhook target.');
        const endpoint = ctx.input.webhookUrl;
        const url = z.url({ protocol: /^https$/ }).safeParse(endpoint);
        if (!url.success) throw failure('Storyblok requires an HTTPS callback URL.');
        const client = clientFor(ctx.auth, parsed.data);
        const spaces = await new StoryblokClient(ctx.auth).listWebhookSpaces();
        if (!spaces.some(space => space.id === parsed.data.spaceId))
          throw failure('The Storyblok space is no longer available to this connection.');
        const secret = randomBytes(32).toString('hex');
        const reconcile = async () => {
          try {
            // This space-scoped inventory is authorized, and the callback URL is
            // unique to this registration. Never choose between same-URL hooks.
            const hooks = await client.listWebhookEndpoints();
            const [match, ...others] = hooks.filter(
              hook => !hook.deleted_at && hook.endpoint === endpoint
            );
            if (!match) return;
            if (
              others.length ||
              hooks.some(hook => !hook.deleted_at && hook.endpoint === undefined) ||
              hooks.filter(hook => hook.id === match.id).length !== 1 ||
              match.space_id !== parsed.data.spaceId ||
              !match.actions ||
              !hasSubscriptions(match.actions) ||
              (match.secret != null && match.secret !== secret)
            ) {
              ctx.warn(
                'Storyblok webhook create cleanup could not confirm a unique matching hook.'
              );
              return;
            }
            await remove(client, match.id);
          } catch {
            ctx.warn('Storyblok webhook create cleanup could not verify removal.');
          }
        };
        let raw: unknown;
        try {
          raw = await client.createWebhookEndpoint({
            name: 'Story Events',
            endpoint,
            secret,
            actions: subscriptions
          });
        } catch (error) {
          const status = getUpstreamErrorStatus(error);
          if (status === undefined || status >= 500 || (status >= 200 && status < 300))
            await reconcile();
          throw error;
        }
        const hook = created.safeParse(raw);
        if (
          !hook.success ||
          hook.data.space_id !== parsed.data.spaceId ||
          hook.data.endpoint !== endpoint ||
          hook.data.secret !== secret ||
          !hasSubscriptions(hook.data.actions)
        ) {
          const recover = created.pick({ id: true }).safeParse(raw);
          if (recover.success) await remove(client, recover.data.id);
          else await reconcile();
          throw failure(
            'Storyblok did not confirm the requested signed webhook. Check the space plan and permissions.'
          );
        }
        return {
          webhookRegistrationIdentifier: String(hook.data.id),
          webhookRegistrationPayload: { ...parsed.data, endpointId: hook.data.id, secret }
        };
      },
      async webhookUnregister(ctx) {
        const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
        if (!saved.success) throw failure('Invalid saved Storyblok webhook.');
        await remove(clientFor(ctx.auth, saved.data), saved.data.endpointId);
      }
    },
    async process(ctx) {
      const { request } = ctx.input;
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      const skip = (
        reason: string,
        status: number,
        headers: Record<string, string> = ack.headers
      ) => {
        ctx.warn(`storyblok_webhook_${reason}`);
        return skipWebhook(`storyblok_webhook_${reason}`, { ...ack, status, headers });
      };
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST')
        return skip('method_invalid', 405, { ...ack.headers, allow: 'POST' });
      let raw: Uint8Array;
      try {
        raw = new Uint8Array(await request.arrayBuffer());
      } catch {
        return skip('body_unreadable', 400);
      }
      const signature = request.headers.get('webhook-signature');
      if (!signature) return skip('signature_missing', 401);
      if (
        !/^[a-f0-9]{40}$/i.test(signature) ||
        !verifyHmacSignature({
          algorithm: 'sha1',
          secret: saved.data.secret,
          payload: raw,
          digest: 'hex',
          signature: signature.toLowerCase()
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
      if (parsed.data.space_id !== saved.data.spaceId) return skip('space_mismatch', 403);
      if (!action.safeParse(parsed.data.action).success) return skip('event_unsupported', 200);
      // Storyblok signs the body but supplies neither a timestamp nor a delivery ID, so
      // publishing a story again sends identical bytes. Only dedupe within a minute.
      const digest = createHash('sha256').update(raw).digest('hex');
      const event = input.safeParse({
        ...(body as object),
        action: parsed.data.action,
        deliveryId: `storyblok:${digest}:${Math.floor(Date.now() / 60_000)}`
      });
      if (!event.success) return skip('event_invalid', 400);
      return {
        response: ack,
        events: [{ payload: event.data, matchers: [], idempotencyKey: event.data.deliveryId }]
      };
    }
  })
  // Automatic groups route by the subscription bound to this endpoint.
  .routingMatchers(async () => [])
  .build();

export const storyTriggers = action.options.map(event =>
  SlateTrigger.create(spec, { key: `story_${event}`, name: actions[event] })
    .triggerGroup(stories)
    .input(input)
    .output(output)
    .eventAttributes(['spaceId', 'storyId', 'storyUuid'])
    .matches(payload => input.safeParse(payload).data?.action === event)
    .map(async ({ input }) => ({
      type: `story.${event}`,
      id: input.deliveryId,
      output: {
        spaceId: input.space_id,
        storyId: input.story_id,
        storyUuid: input.story_uuid,
        fullSlug: input.full_slug,
        oldFullSlug: input.old_full_slug
      }
    }))
    .build()
);
