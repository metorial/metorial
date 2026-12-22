import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { DemioClient } from '../lib/client';
import { spec } from '../spec';

const selectionSchema = z.object({
  eventId: z
    .string()
    .regex(/^[1-9]\d*$/)
    .describe('Event ID from List Events.'),
  dateId: z
    .string()
    .regex(/^[1-9]\d*$/)
    .describe('Session ID from Get Event.')
});
type SelectedSession = z.infer<typeof selectionSchema>;
const idHash = z.string().regex(/^[a-f0-9]{64}$/);
const limit = 5000;
const participantCount = z.number().max(limit);
const scopeSchema = selectionSchema.extend({ credentialId: idHash });
const activityCheckpoint = scopeSchema.extend({
  participants: z.record(idHash, z.number().int().min(0).max(7))
});
const completionCheckpoint = scopeSchema.extend({ finished: z.boolean() });
const sessionSchema = selectionSchema.extend({
  eventName: z.string(),
  scheduledAt: z.number().int().nullable()
});
const participantSchema = z.object({
  email: z.string().trim().min(1),
  name: z.string().optional(),
  attended: z.boolean().optional(),
  status: z.string().min(1).optional(),
  custom_fields: z
    .array(z.object({ id: z.string(), name: z.string(), value: z.string() }))
    .optional()
});
const kindSchema = z.enum([
  'registration_reported',
  'attendance_reported',
  'no_show_reported'
]);
const participantEvent = sessionSchema.extend({
  kind: kindSchema,
  participant: participantSchema
});
const sessionEvent = sessionSchema.extend({ kind: z.literal('finished') });
type ParticipantEvent = z.infer<typeof participantEvent>;
type Event = ParticipantEvent | z.infer<typeof sessionEvent>;
type ParticipantKind = z.infer<typeof kindSchema>;
// Store three observations per email fingerprint without retaining addresses.
const flags = {
  registration_reported: 1,
  attendance_reported: 2,
  no_show_reported: 4
} as const;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const credentialId = (token: string) => digest(`demio-session-activity:${token}`);
const personId = (email: string) => digest(email.trim().toLowerCase());
const eventType = (kind: Event['kind']) => `webinar.${kind}`;
const eventId = (event: Event) =>
  `${eventType(event.kind)}:${event.eventId}:${event.dateId}${
    event.kind === 'finished' ? '' : `:${personId(event.participant.email)}`
  }`;

const parseSelection = (input: unknown) =>
  parseWithServiceError(selectionSchema, input, 'Select a Demio event and session.');

const validateScope = (
  saved: z.infer<typeof scopeSchema> | null,
  current: z.infer<typeof scopeSchema>
) => {
  if (
    saved &&
    (saved.credentialId !== current.credentialId ||
      saved.eventId !== current.eventId ||
      saved.dateId !== current.dateId)
  ) {
    throw createApiServiceError(
      'The saved checkpoint belongs to a different Demio connection or session.',
      { reason: 'demio_session_checkpoint_mismatch' }
    );
  }
};

const readSession = async (client: DemioClient, selection: SelectedSession) => {
  const detail = await client.getEvent(selection.eventId, false);
  const date = parseWithServiceError(
    z.object({ status: z.string().min(1), timestamp: z.number().int().nullish() }),
    String(detail.id) === selection.eventId
      ? detail.dates?.find(d => String(d.date_id) === selection.dateId)
      : undefined,
    'The selected session was not found on this Demio event.'
  );
  return {
    finished: date.status === 'finished',
    session: {
      ...selection,
      eventName: detail.name,
      scheduledAt: date.timestamp ?? null
    }
  };
};

export const sessionActivity = triggerGroup(spec, {
  key: 'session_activity',
  name: 'Webinar Session Activity',
  description: 'Watch registrations and participation reports for one session.',
  selectionSchema,
  eventSchema: participantEvent
})
  .routingMatchers(async ({ auth }) => [{ credentialId: credentialId(auth.token) }])
  .polling({
    intervalSeconds: 1800,
    async pollEvents({ auth, input }) {
      const selection = parseSelection(input.selection);
      const scope = { ...selection, credentialId: credentialId(auth.token) };
      const previous =
        input.state == null
          ? null
          : parseWithServiceError(
              activityCheckpoint,
              input.state,
              'Invalid Demio session activity checkpoint.'
            );
      validateScope(previous, scope);

      const client = new DemioClient(auth);
      const { finished, session } = await readSession(client, selection);
      const report = parseWithServiceError(
        z.array(participantSchema.extend({ email: z.string().optional() })).max(limit),
        await client.getEventDateParticipants(selection.dateId),
        `Demio returned an invalid report or more than ${limit} participants.`
      );
      const participants = { ...previous?.participants };
      const events: { payload: ParticipantEvent; idempotencyKey: string }[] = [];
      const emit = (payload: ParticipantEvent) =>
        events.push({ payload, idempotencyKey: eventId(payload) });

      for (const row of report) {
        // A participant without an email has no stable identity to track.
        const email = row.email?.trim();
        if (!email) continue;
        const participant = { ...row, email };
        const key = personId(email);
        let seen = participants[key] ?? 0;
        const observe = (kind: ParticipantKind) => {
          if (previous && !(seen & flags[kind])) emit({ ...session, kind, participant });
          seen |= flags[kind];
        };
        if (participant.status !== 'banned') observe('registration_reported');
        if (finished && participant.attended === true && participant.status !== 'banned') {
          observe('attendance_reported');
        }
        if (
          finished &&
          participant.attended === false &&
          participant.status === 'did not attend'
        ) {
          observe('no_show_reported');
        }
        if (seen) participants[key] = seen;
      }
      parseWithServiceError(
        participantCount,
        Object.keys(participants).length,
        `The selected Demio session exceeded ${limit} recorded participants.`
      );

      return {
        events,
        updatedState: { ...scope, participants }
      };
    }
  })
  .build();

export const sessionCompletion = triggerGroup(spec, {
  key: 'session_completion',
  name: 'Webinar Session Completion',
  description: 'Watch for the selected webinar session to finish.',
  selectionSchema,
  eventSchema: sessionEvent
})
  .routingMatchers(async ({ auth }) => [{ credentialId: credentialId(auth.token) }])
  .polling({
    intervalSeconds: 1800,
    async pollEvents({ auth, input }) {
      const selection = parseSelection(input.selection);
      const scope = { ...selection, credentialId: credentialId(auth.token) };
      const previous =
        input.state == null
          ? null
          : parseWithServiceError(
              completionCheckpoint,
              input.state,
              'Invalid Demio session completion checkpoint.'
            );
      validateScope(previous, scope);
      if (previous?.finished) return { events: [], updatedState: previous };

      const { finished, session } = await readSession(new DemioClient(auth), selection);
      const payload = { ...session, kind: 'finished' } as const;
      return {
        events: previous && finished ? [{ payload, idempotencyKey: eventId(payload) }] : [],
        updatedState: { ...scope, finished }
      };
    }
  })
  .build();

export const webinarFinished = SlateTrigger.create(spec, {
  key: 'webinar_finished',
  name: 'Webinar Session Finished',
  description: 'A watched Demio session is first reported as finished.'
})
  .triggerGroup(sessionCompletion)
  .input(sessionEvent)
  .output(sessionSchema)
  .eventAttributes(['eventId', 'dateId'])
  .matches(value => sessionEvent.safeParse(value).success)
  .map(async ({ input: { kind, ...output } }) => ({
    type: eventType(kind),
    id: eventId({ kind, ...output }),
    output
  }))
  .build();

const makeParticipantTrigger = (kind: ParticipantKind, name: string, description: string) => {
  const inputSchema = participantEvent.extend({ kind: z.literal(kind) });
  return SlateTrigger.create(spec, { key: `webinar_${kind}`, name, description })
    .triggerGroup(sessionActivity)
    .input(inputSchema)
    .output(participantEvent.omit({ kind: true }))
    .eventAttributes(['eventId', 'dateId'])
    .matches(value => inputSchema.safeParse(value).success)
    .map(async ({ input: { kind, ...output } }) => ({
      type: eventType(kind),
      id: eventId({ kind, ...output }),
      output
    }))
    .build();
};

export const webinarRegistrationReported = makeParticipantTrigger(
  'registration_reported',
  'Webinar Registration Reported',
  'A new participant appears in the watched Demio session report.'
);
export const webinarAttendanceReported = makeParticipantTrigger(
  'attendance_reported',
  'Webinar Attendance Reported',
  'A finished Demio session report shows that a participant attended.'
);
export const webinarNoShowReported = makeParticipantTrigger(
  'no_show_reported',
  'Webinar No-show Reported',
  'A finished Demio session report marks a participant as not having attended.'
);
