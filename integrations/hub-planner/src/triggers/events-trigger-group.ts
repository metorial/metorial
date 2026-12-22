import { createHash } from 'node:crypto';
import { SlateTrigger, skipWebhook, timingSafeStringEqual, triggerGroup } from 'slates';
import { z } from 'zod';
import { spec } from '../spec';
import { eventSchema, familyKey, record, topics } from './event-schemas';
import { listTargets, register, registration, unregister } from './registration';

type Event = z.infer<typeof eventSchema>;

// https://github.com/hubplanner/API/blob/master/Sections/webhooks.md
export const events = triggerGroup(spec, {
  key: 'account_events',
  name: 'Account Events',
  description: 'Receives project, resource, booking, and time entry changes from Hub Planner.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: ctx => listTargets(ctx.auth?.token, ctx.input.pageToken),
      webhookRegister: ctx => register(ctx.auth?.token, ctx.input),
      webhookUnregister: ctx =>
        unregister(ctx.auth?.token, ctx.input.webhookRegistrationPayload)
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `hub_planner_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      // Hub Planner authenticates with a private per-subscription token, not a signed envelope.
      if (!timingSafeStringEqual(saved.data.secret, request.headers.get('hubplanner-token')))
        return skip('token_invalid', 401);
      let raw: unknown;
      let bytes: ArrayBuffer;
      try {
        bytes = await request.arrayBuffer();
        raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      } catch {
        return skip('json_invalid', 400);
      }
      const rows = z
        .array(record)
        .nonempty()
        .safeParse(Array.isArray(raw) ? raw : [raw]);
      if (!rows.success) return skip('envelope_invalid', 400);
      const bodyDigest = createHash('sha256').update(new Uint8Array(bytes)).digest('hex');
      const deliveries = new Map<string, Event>();
      for (const body of rows.data) {
        const topic = topics.safeParse(body.event);
        if (!topic.success) return skip('event_unsupported', 200);
        if (topic.data !== saved.data.event) return skip('subscription_mismatch', 403);
        if (Array.isArray(raw) !== (topic.data === 'booking.delete.multiple'))
          return skip('envelope_invalid', 400);
        const idField =
          topic.data === 'project.update'
            ? 'projectId'
            : topic.data === 'resource.update'
              ? 'resourceId'
              : topic.data.startsWith('booking.')
                ? 'bookingId'
                : 'timeEntryId';
        const entityId = body[idField];
        if (typeof entityId !== 'string' || !entityId) return skip('envelope_invalid', 400);
        const event = eventSchema.safeParse({
          event: topic.data,
          entityId,
          projectId: typeof body.projectId === 'string' ? body.projectId : undefined,
          resourceId: typeof body.resourceId === 'string' ? body.resourceId : undefined,
          companyId: saved.data.companyId,
          deliveryId: `${saved.data.subscriptionId}:${entityId}:${bodyDigest}`,
          payload: body
        });
        if (!event.success) return skip('envelope_invalid', 400);
        deliveries.set(event.data.deliveryId, event.data);
      }
      return {
        events: [...deliveries].map(([idempotencyKey, payload]) => ({
          payload,
          idempotencyKey,
          matchers: [] // Automatic routing uses the target subscription.
        })),
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => []) // Automatic routing uses the target subscription.
  .build();

export const accountTriggers = [
  { key: 'project_changed', name: 'Project Created or Updated' },
  { key: 'resource_changed', name: 'Resource Created or Updated' },
  { key: 'booking_events', name: 'Booking Events' },
  { key: 'time_entry_events', name: 'Time Entry Events' }
].map(({ key, name }) => {
  const schema = eventSchema.extend({
    event: topics.extract(topics.options.filter(topic => familyKey(topic) === key))
  });
  return SlateTrigger.create(spec, { key, name })
    .triggerGroup(events)
    .input(schema)
    .output(schema)
    .eventAttributes(['entityId', 'companyId', 'event', 'projectId', 'resourceId'])
    .matches(payload => schema.safeParse(payload).success)
    .map(async ctx => ({
      type: ctx.input.event.replace('timeEntry.', 'time_entry.'),
      id: ctx.input.deliveryId,
      output: ctx.input
    }))
    .build();
});
