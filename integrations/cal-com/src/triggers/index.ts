import { randomBytes } from 'node:crypto';
import {
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { calComServiceError } from '../lib/errors';
import { spec } from '../spec';

const eventTypes = ['BOOKING_CREATED', 'BOOKING_RESCHEDULED', 'BOOKING_CANCELLED'] as const;
const types = {
  BOOKING_CREATED: ['booking_created', 'Booking Created', 'booking.created'],
  BOOKING_RESCHEDULED: ['booking_rescheduled', 'Booking Rescheduled', 'booking.rescheduled'],
  BOOKING_CANCELLED: ['booking_cancelled', 'Booking Cancelled', 'booking.cancelled']
} as const;
const version = '2021-10-20';
const id = z.number().int().positive();
// Cal.com stores webhook IDs as UUID strings, although its API reference types them as numbers.
const webhookId = z.union([z.string().regex(/^[A-Za-z0-9_-]{1,128}$/), id]);
const seatUid = z.string().min(1).max(128);
const httpsUrl = z.url({ protocol: /^https$/ }).refine(value => {
  const url = new URL(value);
  return !url.username && !url.password && !url.hash;
});
const target = z.object({ baseUrl: httpsUrl, userId: id });
const registration = target.extend({
  hookId: webhookId,
  secret: z.string().regex(/^[a-f0-9]{64}$/)
});
const hook = z.object({
  id: webhookId,
  userId: id,
  subscriberUrl: httpsUrl,
  active: z.literal(true),
  triggers: z.array(z.string()),
  secret: registration.shape.secret,
  version: z.literal(version).optional(),
  payloadTemplate: z.nullish(z.literal(''))
});
const eventSchema = z.object({
  instance: httpsUrl,
  triggerEvent: z.enum(eventTypes),
  createdAt: z.iso.datetime({ offset: true }),
  payload: z.object({
    uid: z.string().min(1),
    bookingId: id,
    title: z.string(),
    startTime: z.iso.datetime({ offset: true }),
    endTime: z.iso.datetime({ offset: true }),
    organizer: z.object({ id }),
    attendeeSeatId: seatUid.nullish(),
    attendees: z
      .array(
        z.object({
          bookingSeat: z.object({ referenceUid: seatUid, bookingId: id.optional() }).nullish()
        })
      )
      .optional(),
    rescheduleUid: z.string().nullish()
  })
});
const output = z.object({
  bookingUid: z.string(),
  bookingId: id,
  seatUid: seatUid.nullable(),
  organizerId: id,
  title: z.string(),
  occurredAt: z.string(),
  startTime: z.string(),
  endTime: z.string(),
  previousBookingUid: z.string().nullable()
});
const targetId = (value: z.infer<typeof target>) =>
  JSON.stringify([value.baseUrl, value.userId]);
function getSeatUid(payload: z.infer<typeof eventSchema>['payload']) {
  if (payload.attendeeSeatId) return payload.attendeeSeatId;
  // For a seat-specific delivery Cal.com documents exactly one attendee.
  // Older payloads can list several seats without identifying the affected one.
  if (payload.attendees?.length !== 1) return null;
  const seat = payload.attendees[0]?.bookingSeat;
  return seat && (seat.bookingId === undefined || seat.bookingId === payload.bookingId)
    ? seat.referenceUid
    : null;
}

function eventId(value: z.infer<typeof eventSchema>) {
  const bookedSeat = getSeatUid(value.payload);
  return JSON.stringify([
    value.instance,
    value.payload.organizer.id,
    value.triggerEvent,
    value.payload.uid,
    ...(bookedSeat === null ? [] : [bookedSeat])
  ]);
}

async function current(token: string, value: string) {
  const parsed = parseWithServiceError(httpsUrl, value, 'Invalid Cal.com instance URL.');
  const url = new URL(parsed);
  if (url.search) throw calComServiceError('The Cal.com instance URL cannot contain a query.');
  const baseUrl = url.href.replace(/\/+$/, '');
  const client = new Client({ token, baseUrl });
  const profile = await client.getMe();
  const scoped = parseWithServiceError(
    target,
    { baseUrl, userId: profile?.id },
    'Invalid Cal.com profile.'
  );
  return {
    client,
    scoped,
    name:
      typeof profile?.name === 'string' && profile.name ? profile.name : 'Personal bookings'
  };
}

export const bookingEvents = triggerGroup(spec, {
  key: 'booking_events',
  name: 'Booking Events',
  description: 'Bookings organized by the connected Cal.com user.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw calComServiceError('Invalid Cal.com page token.');
        const { scoped, name } = await current(ctx.auth.token, ctx.config.baseUrl);
        return {
          targets: [
            {
              webhookTargetIdentifier: targetId(scoped),
              webhookTargetPayload: scoped,
              metadata: scoped,
              name,
              targetOwnership: 'single_user'
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const expected = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Cal.com webhook target.'
        );
        const { client, scoped } = await current(ctx.auth.token, ctx.config.baseUrl);
        if (
          targetId(scoped) !== targetId(expected) ||
          targetId(scoped) !== ctx.input.webhookTargetIdentifier
        ) {
          throw calComServiceError('The Cal.com profile does not match the webhook target.');
        }
        const subscriberUrl = parseWithServiceError(
          httpsUrl,
          ctx.input.webhookUrl,
          'Cal.com requires an HTTPS webhook URL.'
        );
        const secret = randomBytes(32).toString('hex');
        const created = await client.createWebhook({
          subscriberUrl,
          secret,
          version,
          active: true,
          triggers: eventTypes
        });
        const parsed = hook.safeParse(created);
        if (
          !parsed.success ||
          parsed.data.userId !== scoped.userId ||
          parsed.data.subscriberUrl !== subscriberUrl ||
          parsed.data.secret !== secret ||
          parsed.data.triggers.length !== eventTypes.length ||
          !eventTypes.every(event => parsed.data.triggers.includes(event))
        ) {
          const createdId = webhookId.safeParse(created?.id);
          if (createdId.success) {
            try {
              await client.deleteWebhook(createdId.data);
            } catch {
              ctx.warn({ message: 'calcom_webhook_registration_rollback_failed' });
            }
          } else {
            ctx.warn({ message: 'calcom_webhook_registration_id_unavailable' });
          }
          throw calComServiceError(
            'Cal.com did not confirm the requested webhook configuration.'
          );
        }
        return {
          webhookRegistrationIdentifier: String(parsed.data.id),
          webhookRegistrationPayload: { ...scoped, hookId: parsed.data.id, secret }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Cal.com webhook.'
        );
        const { client, scoped } = await current(ctx.auth.token, ctx.config.baseUrl);
        if (targetId(scoped) !== targetId(saved))
          throw calComServiceError(
            'The saved webhook belongs to a different Cal.com profile.'
          );
        try {
          await client.deleteWebhook(saved.hookId);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
          const take = 250;
          for (let page = 0; page < 10; page++) {
            const hooks = parseWithServiceError(
              z.array(z.object({ id: webhookId, userId: id })).max(take),
              await client.listWebhooks({ take, skip: page * take }),
              'Cal.com did not return a valid list of personal webhooks.'
            );
            if (
              hooks.some(entry => entry.userId !== saved.userId || entry.id === saved.hookId)
            )
              throw error;
            if (hooks.length < take) return;
          }
          throw error;
        }
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `calcom_webhook_${reason}`;
        ctx.warn({ message: code });
        return skipWebhook(code, { status, headers });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const signature = request.headers.get('x-cal-signature-256');
      if (!signature || !/^[a-f0-9]{64}$/.test(signature))
        return skip('signature_invalid', 401);
      const raw = Buffer.from(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: saved.data.secret,
          signature,
          digest: 'hex',
          payload: raw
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
      const envelope = z.object({ triggerEvent: z.string() }).passthrough().safeParse(payload);
      if (!envelope.success) return skip('envelope_invalid', 400);
      if (!eventTypes.some(type => type === envelope.data.triggerEvent))
        return skip('event_unsupported', 200);
      const event = eventSchema.safeParse({ ...envelope.data, instance: saved.data.baseUrl });
      if (!event.success) return skip('envelope_invalid', 400);
      if (event.data.payload.organizer.id !== saved.data.userId)
        return skip('target_mismatch', 403);
      const age = Date.now() - Date.parse(event.data.createdAt);
      if (!Number.isFinite(age) || age < -300_000 || age > 86_400_000)
        return skip('timestamp_outside_window', 401);
      // Automatic webhook deliveries are scoped to this personal subscription.
      return {
        events: [{ payload: event.data, matchers: [], idempotencyKey: eventId(event.data) }],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async () => [])
  .build();

export const bookingTriggers = eventTypes.map(type => {
  const [key, name, mappedType] = types[type];
  return SlateTrigger.create(spec, { key, name })
    .triggerGroup(bookingEvents)
    .input(eventSchema)
    .output(output)
    .eventAttributes(['bookingUid', 'organizerId', 'seatUid'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return event.success && event.data.triggerEvent === type;
    })
    .map(async ({ input }) => ({
      type: mappedType,
      id: eventId(input),
      output: {
        bookingUid: input.payload.uid,
        bookingId: input.payload.bookingId,
        seatUid: getSeatUid(input.payload),
        organizerId: input.payload.organizer.id,
        title: input.payload.title,
        occurredAt: input.createdAt,
        startTime: input.payload.startTime,
        endTime: input.payload.endTime,
        previousBookingUid: input.payload.rescheduleUid ?? null
      }
    }))
    .build();
});
