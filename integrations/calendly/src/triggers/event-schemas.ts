import { z } from 'zod';

export const calendlyEvents = ['invitee.created', 'invitee.canceled'] as const;
export const userUri = z
  .string()
  .regex(/^https:\/\/api\.calendly\.com\/users\/[A-Za-z0-9_-]+$/);
const uuid = '[A-Za-z0-9_-]+';
const scheduledEventPath = `https://api\\.calendly\\.com/scheduled_events/${uuid}`;
const scheduledEventUri = z.string().regex(new RegExp(`^${scheduledEventPath}$`));
const inviteeUri = z.string().regex(new RegExp(`^${scheduledEventPath}/invitees/${uuid}$`));
const dateTime = z.iso.datetime({ offset: true });

export const calendlyEnvelopeSchema = z.object({
  event: z.string().min(1),
  created_at: dateTime,
  created_by: userUri
});
const scheduledEventSchema = z.looseObject({
  uri: scheduledEventUri,
  // Nullable per InviteePayloadScheduledEvent:
  // https://developer.calendly.com/openapi/calendly-api.yaml
  name: z.string().nullish(),
  start_time: dateTime.optional(),
  end_time: dateTime.optional()
});
const cancellationSchema = z.looseObject({
  canceled_by: z.string().optional(),
  reason: z.string().nullish(),
  canceler_type: z.string().optional(),
  created_at: dateTime.optional()
});
export const calendlyEventSchema = calendlyEnvelopeSchema
  .extend({
    event: z.enum(calendlyEvents),
    payload: z.looseObject({
      uri: inviteeUri,
      event: scheduledEventUri.optional(),
      email: z.string(),
      name: z.string(),
      status: z.string().min(1),
      scheduled_event: scheduledEventSchema.optional(),
      cancellation: cancellationSchema.nullish(),
      rescheduled: z.boolean().optional(),
      old_invitee: inviteeUri.nullish(),
      new_invitee: inviteeUri.nullish()
    })
  })
  .refine(({ payload }) => {
    const uri = payload.event ?? payload.scheduled_event?.uri;
    return Boolean(
      uri &&
        payload.uri.startsWith(`${uri}/invitees/`) &&
        (!payload.scheduled_event || payload.scheduled_event.uri === uri)
    );
  });

export const inviteeOutputSchema = z.object({
  inviteeUri,
  scheduledEventUri,
  eventName: z.string().optional(),
  name: z.string(),
  email: z.string(),
  status: z.string(),
  occurredAt: dateTime,
  startTime: dateTime.optional(),
  endTime: dateTime.optional(),
  cancellation: cancellationSchema.nullish(),
  rescheduled: z.boolean().optional(),
  oldInviteeUri: inviteeUri.nullish(),
  newInviteeUri: inviteeUri.nullish(),
  invitee: calendlyEventSchema.shape.payload
});

export const calendlyEventId = (event: z.infer<typeof calendlyEventSchema>) =>
  `${event.event}:${event.payload.uri}`;
