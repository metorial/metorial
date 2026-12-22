import { createHash } from 'node:crypto';
import { createApiServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const initialToken = '1';
const maxChanges = 10_000;
const cursorSchema = z.string().regex(/^[1-9]\d{0,31}$/);
const checkpointSchema = z.object({
  version: z.literal(1),
  token: cursorSchema
});
const positiveInt = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const optionalText = z.string().nullish();
const actions = {
  I: 'appointment.created',
  U: 'appointment.modified',
  D: 'appointment.deleted'
} as const;
const actionSchema = z.enum(['I', 'U', 'D']);
const syncRowSchema = z
  .object({
    SyncStatus: actionSchema,
    ID: positiveInt.optional(),
    ExternalID: optionalText,
    CalendarID: z.number().int().nullish(),
    ServiceIDs: optionalText,
    StartDateTimeUTC: optionalText,
    EndDateTimeUTC: optionalText,
    BookingDateUTC: optionalText,
    SyncKey: z.number().int().nullish()
  })
  .refine(row => row.ID !== undefined || Boolean(row.ExternalID?.trim()));
const outputSchema = z.object({
  appointmentId: positiveInt.nullable(),
  appointmentUid: z.string().nullable(),
  calendarId: z.number().int().nullable(),
  serviceIds: z.array(z.string()),
  startDateTimeUTC: z.string().nullable(),
  endDateTimeUTC: z.string().nullable(),
  bookingDateUTC: z.string().nullable()
});
const eventSchema = outputSchema.extend({ action: actionSchema, eventId: z.string().min(1) });
const accountFingerprint = (publicKey: string) =>
  createHash('sha256').update('etermin:appointment-sync:').update(publicKey).digest('hex');
const pollError = (reason: string, message: string) =>
  createApiServiceError(message, { reason: `etermin_poll_${reason}` });
const text = (value: string | null | undefined) => value?.trim() || null;

export const appointmentEvents = triggerGroup(spec, {
  key: 'appointment_events',
  name: 'Appointment Events',
  description:
    'Watch inserted, modified, and deleted appointments using the eTermin sync feed.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const initializing = ctx.input.state === null;
      const saved = checkpointSchema.safeParse(ctx.input.state);
      if (!initializing && !saved.success)
        throw pollError(
          'invalid_checkpoint',
          'The saved appointment sync checkpoint is invalid.'
        );
      const token = saved.success ? saved.data.token : initialToken;
      const { rows, nextToken } = await new Client(ctx.auth).syncAppointments(token);
      const cursor = cursorSchema.safeParse(nextToken);
      if (
        !cursor.success ||
        !Array.isArray(rows) ||
        (rows.length > 0 && cursor.data === token)
      )
        throw pollError(
          'invalid_response',
          'eTermin returned an invalid sync batch or no next sync token. The checkpoint was not advanced.'
        );
      const updatedState = { version: 1, token: cursor.data };
      if (initializing) return { events: [], updatedState };

      const changes = z.array(syncRowSchema).max(maxChanges).safeParse(rows);
      if (!changes.success)
        throw pollError(
          'invalid_changes',
          'eTermin returned a malformed or oversized appointment batch. The checkpoint was not advanced.'
        );
      const events = new Map<string, z.infer<typeof eventSchema>>();
      for (const row of changes.data) {
        const appointmentId = row.ID ?? null;
        const appointmentUid = text(row.ExternalID);
        const idempotencyKey = JSON.stringify([
          token,
          appointmentId ?? appointmentUid,
          row.SyncStatus,
          row.SyncKey ?? null
        ]);
        const payload = {
          action: row.SyncStatus,
          eventId: idempotencyKey,
          appointmentId,
          appointmentUid,
          calendarId: row.CalendarID ?? null,
          serviceIds:
            row.ServiceIDs?.split(',')
              .map(id => id.trim())
              .filter(Boolean) ?? [],
          startDateTimeUTC: text(row.StartDateTimeUTC),
          endDateTimeUTC: text(row.EndDateTimeUTC),
          bookingDateUTC: text(row.BookingDateUTC)
        };
        // Rows sharing an identity are versions of one change. Throwing would replay
        // the same batch forever, so the later row wins.
        events.set(idempotencyKey, payload);
      }
      return {
        events: [...events].map(([idempotencyKey, payload]) => ({ idempotencyKey, payload })),
        updatedState
      };
    }
  })
  .routingMatchers(async ({ auth }) => [{ account: accountFingerprint(auth.publicKey) }])
  .build();

const appointmentTrigger = (
  key: string,
  name: string,
  action: z.infer<typeof actionSchema>
) => {
  const input = eventSchema.extend({ action: z.literal(action) });
  return SlateTrigger.create(spec, { key, name })
    .triggerGroup(appointmentEvents)
    .input(input)
    .output(outputSchema)
    .eventAttributes(['appointmentId', 'appointmentUid', 'calendarId'])
    .matches(payload => input.safeParse(payload).success)
    .map(async ({ input: { action, eventId, ...output } }) => ({
      type: actions[action],
      id: eventId,
      output
    }))
    .build();
};

export const appointmentCreated = appointmentTrigger(
  'appointment_created',
  'Appointment Created',
  'I'
);
export const appointmentModified = appointmentTrigger(
  'appointment_modified',
  'Appointment Modified',
  'U'
);
export const appointmentDeleted = appointmentTrigger(
  'appointment_deleted',
  'Appointment Deleted',
  'D'
);
