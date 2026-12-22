import { SlateTrigger, skipWebhook, timingSafeStringEqual, triggerGroup } from 'slates';
import { spec } from '../spec';
import { entityPayload, eventSchema, topics } from './event-schemas';
import {
  hookName,
  listTargets,
  register,
  registration,
  resolveAuth,
  secretHeader,
  unregister
} from './registration';

const subscription = new Set(topics.map(topic => `ContentManagement.${topic}`));

export const contentEvents = triggerGroup(spec, {
  key: 'content_events',
  name: 'Content Events',
  description: 'Receives Contentful entry and asset changes from spaces you can manage.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: ctx =>
        listTargets(resolveAuth(ctx.auth, ctx.config.region), ctx.input.pageToken, reason =>
          ctx.warn(reason)
        ),
      webhookRegister: ctx =>
        register(resolveAuth(ctx.auth, ctx.config.region), ctx.input, reason =>
          ctx.warn(reason)
        ),
      webhookUnregister: ctx =>
        unregister(
          resolveAuth(ctx.auth, ctx.config.region),
          ctx.input.webhookRegistrationPayload
        )
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `contentful_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      // Use a private per-hook header; Contentful's HMAC secret is shared by the whole space.
      if (
        !timingSafeStringEqual(
          `Bearer ${saved.data.secret}`,
          request.headers.get(secretHeader)
        )
      )
        return skip('secret_invalid', 401);
      if (request.headers.get('x-contentful-webhook-name') !== hookName(saved.data.hookId))
        return skip('hook_mismatch', 403);
      const topic = request.headers.get('x-contentful-topic');
      if (!topic) return skip('topic_missing', 400);
      if (!subscription.has(topic)) return skip('event_unsupported', 200);
      let json: unknown;
      try {
        json = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return skip('json_invalid', 400);
      }
      const entity = entityPayload.safeParse(json);
      if (!entity.success) return skip('envelope_invalid', 400);
      const { sys } = entity.data;
      if (sys.space.sys.id !== saved.data.spaceId) return skip('space_mismatch', 403);
      const [, kind, action] = topic.split('.');
      if (
        sys.type !== kind &&
        !((action === 'delete' || action === 'unpublish') && sys.type === `Deleted${kind}`)
      )
        return skip('entity_mismatch', 400);
      const payload = eventSchema.safeParse({
        id: request.headers.get('x-contentful-idempotency-key'),
        kind,
        action,
        spaceId: sys.space.sys.id,
        environmentId: sys.environment.sys.id,
        resourceId: sys.id,
        contentTypeId: sys.contentType?.sys.id,
        payload: entity.data
      });
      if (!payload.success) return skip('event_invalid', 400);
      return {
        // Automatic subscriptions route this registration directly.
        events: [{ payload: payload.data, idempotencyKey: payload.data.id, matchers: [] }],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => []) // Automatic subscriptions route by target.
  .build();

export const contentTriggers = (
  [
    { kind: 'Entry', key: 'entry_events', name: 'Entry Events' },
    { kind: 'Asset', key: 'asset_events', name: 'Asset Events' }
  ] as const
).map(family => {
  const schema = eventSchema.extend({ kind: eventSchema.shape.kind.extract([family.kind]) });
  return SlateTrigger.create(spec, { key: family.key, name: family.name })
    .triggerGroup(contentEvents)
    .input(schema)
    .output(schema)
    .eventAttributes(['spaceId', 'environmentId', 'resourceId', 'contentTypeId', 'action'])
    .matches(payload => schema.safeParse(payload).success)
    .map(async ctx => ({
      type: `${family.kind.toLowerCase()}.${ctx.input.action}`,
      id: ctx.input.id,
      output: ctx.input
    }))
    .build();
});
