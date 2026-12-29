import {
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from '@slates/provider';
import { spec } from '../spec';
import {
  calendlyEnvelopeSchema,
  calendlyEventId,
  calendlyEventSchema,
  calendlyEvents,
  inviteeOutputSchema
} from './event-schemas';
import { calendlyAutoRegistration, calendlyRegistrationSchema } from './registration';

export const scheduledEvents = triggerGroup(spec, {
  key: 'scheduled_events',
  name: 'Scheduled events',
  description: 'Bookings and cancellations for the connected Calendly user.',
  eventSchema: calendlyEventSchema
})
  .webhook({
    autoRegistration: calendlyAutoRegistration,
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `calendly_webhook_${reason}`;
        ctx.warn({ message: code });
        return skipWebhook(code, { status, headers });
      };
      const saved = calendlyRegistrationSchema.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const header = request.headers.get('calendly-webhook-signature');
      if (!header) return skip('signature_missing', 401);
      const parts = header.split(',').map(part => part.trim());
      const timestamps = parts.filter(part => part.startsWith('t='));
      const signatures = parts.filter(part => part.startsWith('v1='));
      const timestamp = timestamps[0]?.slice(2);
      const signature = signatures[0];
      if (
        timestamps.length !== 1 ||
        !timestamp ||
        !/^\d{1,12}$/.test(timestamp) ||
        signatures.length !== 1 ||
        !signature ||
        !/^v1=[a-f0-9]{64}$/.test(signature)
      ) {
        return skip('signature_invalid', 401);
      }
      // Calendly issues a fresh signed timestamp for each retry.
      if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 180) {
        return skip('timestamp_outside_window', 401);
      }
      const raw = Buffer.from(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: saved.data.signingKey,
          payload: Buffer.concat([Buffer.from(`${timestamp}.`), raw]),
          digest: 'hex',
          prefix: 'v1=',
          signature
        })
      ) {
        return skip('signature_invalid', 401);
      }
      let payload: unknown;
      try {
        payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('json_invalid', 400);
      }
      const envelope = calendlyEnvelopeSchema.safeParse(payload);
      if (!envelope.success) return skip('envelope_invalid', 400);
      if (envelope.data.created_by !== saved.data.creator) return skip('target_mismatch', 403);
      if (!calendlyEvents.some(event => event === envelope.data.event)) {
        return skip('event_unsupported', 200);
      }
      const event = calendlyEventSchema.safeParse(payload);
      if (!event.success) return skip('envelope_invalid', 400);
      // Automatic webhook deliveries are scoped to the saved user subscription.
      return {
        events: [
          { payload: event.data, matchers: [], idempotencyKey: calendlyEventId(event.data) }
        ],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async () => [])
  .build();

export const calendlyTriggers = calendlyEvents.map(type => {
  const created = type === 'invitee.created';
  return SlateTrigger.create(spec, {
    key: created ? 'invitee_created' : 'invitee_canceled',
    name: created ? 'Invitee Booked' : 'Invitee Canceled',
    description: created
      ? 'An invitee books a meeting with the connected user.'
      : 'An invitee’s booking with the connected user is canceled.'
  })
    .triggerGroup(scheduledEvents)
    .input(calendlyEventSchema)
    .output(inviteeOutputSchema)
    .eventAttributes(['inviteeUri', 'scheduledEventUri', 'status'])
    .matches(payload => {
      const parsed = calendlyEventSchema.safeParse(payload);
      return parsed.success && parsed.data.event === type;
    })
    .map(async ctx => {
      const event = ctx.input;
      const invitee = event.payload;
      return {
        type,
        id: calendlyEventId(event),
        output: {
          inviteeUri: invitee.uri,
          scheduledEventUri: invitee.uri.slice(0, invitee.uri.indexOf('/invitees/')),
          eventName: invitee.scheduled_event?.name ?? undefined,
          name: invitee.name,
          email: invitee.email,
          status: invitee.status,
          occurredAt: event.created_at,
          startTime: invitee.scheduled_event?.start_time,
          endTime: invitee.scheduled_event?.end_time,
          cancellation: invitee.cancellation,
          rescheduled: invitee.rescheduled,
          oldInviteeUri: invitee.old_invitee,
          newInviteeUri: invitee.new_invitee,
          invitee
        }
      };
    })
    .build();
});
