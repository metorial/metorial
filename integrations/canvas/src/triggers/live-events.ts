import { createHash } from 'node:crypto';
import { parseWithServiceError, SlateTrigger, skipWebhook, triggerGroup } from 'slates';
import { z } from 'zod';
import { createCanvasClient } from '../lib/client';
import { spec } from '../spec';
import { verifyCanvasEvent } from './live-events-signature';

const numericId = z
  .union([z.string().regex(/^[1-9]\d*$/), z.number().int().positive()])
  .transform(String);
const uuid = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const domain = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z0-9-]+$/)
  .max(253);
const registrationSchema = z.object({
  rootAccountUuid: uuid.meta({
    title: 'Canvas root account UUID',
    description: 'The metadata.root_account_uuid of your signed Canvas event.'
  }),
  canvasDomain: domain.meta({
    title: 'Canvas domain',
    description: 'The hostname you used to connect to Canvas.'
  }),
  adminUserId: z
    .string()
    .regex(/^[1-9]\d*$/)
    .meta({
      title: 'Connected Canvas administrator user ID',
      description: 'Use who_am_i on the administrator connection to find its user ID.'
    })
});
const idString = z.string().min(1);
const claimsSchema = z.object({
  metadata: z.object({
    root_account_uuid: uuid,
    root_account_id: numericId,
    event_time: z.string().min(1),
    event_name: z.string().min(1),
    producer: z.literal('canvas').optional(),
    hostname: domain.nullish(),
    context_type: z.string().nullish(),
    context_id: numericId.nullish(),
    user_id: numericId.nullish(),
    request_id: z.string().nullish(),
    job_id: numericId.nullish()
  }),
  body: z.record(z.string(), z.unknown()),
  exp: z.number().int().optional(),
  nbf: z.number().int().optional()
});

const families = {
  assignments: [
    'assignment_created',
    'assignment_updated',
    'assignment_group_created',
    'assignment_group_updated',
    'assignment_override_created',
    'assignment_override_updated'
  ],
  courses: [
    'course_created',
    'course_updated',
    'course_completed',
    'course_progress',
    'course_section_created',
    'course_section_updated'
  ],
  enrollments: [
    'enrollment_created',
    'enrollment_updated',
    'enrollment_state_created',
    'enrollment_state_updated'
  ],
  grades: ['grade_change', 'course_grade_change', 'grade_override'],
  submissions: [
    'submission_created',
    'submission_updated',
    'submission_comment_created',
    'submission_custom_grade_status'
  ],
  quizzes: ['quiz_submitted']
} as const;
const bodyIds: Record<string, string> = {
  assignment_created: 'assignment_id',
  assignment_updated: 'assignment_id',
  assignment_group_created: 'assignment_group_id',
  assignment_group_updated: 'assignment_group_id',
  assignment_override_created: 'assignment_override_id',
  assignment_override_updated: 'assignment_override_id',
  course_created: 'course_id',
  course_updated: 'course_id',
  course_completed: 'course.id',
  course_progress: 'course.id',
  course_section_created: 'course_section_id',
  course_section_updated: 'course_section_id',
  enrollment_created: 'enrollment_id',
  enrollment_updated: 'enrollment_id',
  enrollment_state_created: 'enrollment_id',
  enrollment_state_updated: 'enrollment_id',
  grade_change: 'submission_id',
  course_grade_change: 'user_id',
  grade_override: 'score_id',
  submission_created: 'submission_id',
  submission_updated: 'submission_id',
  submission_comment_created: 'submission_comment_id',
  submission_custom_grade_status: 'submission_id',
  quiz_submitted: 'submission_id'
};
const eventSchema = z.object({
  eventId: idString,
  eventName: z.enum(Object.values(families).flat()),
  occurredAt: z.string().datetime(),
  rootAccountUuid: uuid,
  rootAccountId: idString,
  resourceId: idString,
  courseId: idString.nullable(),
  userId: idString.nullable(),
  data: z.record(z.string(), z.unknown())
});
const matcher = (canvasDomain: string, adminUserId: string) => ({ canvasDomain, adminUserId });
const getId = (value: unknown) => {
  const parsed = numericId.safeParse(value);
  return parsed.success ? parsed.data : null;
};
const nestedId = z.object({ id: numericId });
const getNestedId = (value: unknown) => {
  const parsed = nestedId.safeParse(value);
  return parsed.success ? parsed.data.id : null;
};

export const liveEvents = triggerGroup(spec, {
  key: 'live_events',
  name: 'Canvas Live Events',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registrationSchema,
      fullConfigSchema: registrationSchema,
      setup: async ctx => ({
        webhookSetupDocument: [
          'A Canvas root-account administrator must own this subscription. Connect that administrator to the same Canvas domain and run `who_am_i` for the connected user ID.',
          'If you do not know the root account UUID, capture a signed Canvas-format event at a private HTTPS endpoint you control, then read `metadata.root_account_uuid` from the decoded JWT claims. Do not send live events to a public request inspector.',
          'Complete this form **before saving or testing** the final callback URL.',
          `In Canvas **Data Services → Live Events**, configure an HTTPS subscription for \`${ctx.input.webhookUrl}\`. Turn **Sign Payload** on, select **Canvas** format, and select the supported event names you want to receive.`
        ].join('\n\n'),
        partialWebhookRegistrationPayload: {}
      }),
      finish: async ctx => ({
        webhookRegistrationPayload: parseWithServiceError(
          registrationSchema,
          ctx.input.userWebhookRegistrationPayload,
          'Provide the Canvas root account UUID, connected domain, and administrator user ID.'
        )
      })
    },
    process: async ctx => {
      const { request } = ctx.input;
      const skip = (
        reason: string,
        status: number,
        body: string,
        headers?: Record<string, string>
      ) => {
        const code = `canvas_webhook_${reason}`;
        ctx.warn({ message: body, data: { reason: code } });
        return skipWebhook(code, { status, body, headers });
      };
      const registration = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!registration.success)
        return skip('registration_invalid', 500, 'Invalid Canvas Live Events registration.');
      if (request.method !== 'POST')
        return skip('method_invalid', 405, 'Use POST.', { Allow: 'POST' });
      let raw: string;
      try {
        raw = new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer());
      } catch {
        return skip('body_invalid', 400, 'Invalid Canvas webhook encoding.');
      }
      if (!raw) return skip('signature_missing', 401, 'Expected a signed Canvas JWT.');
      const token = await verifyCanvasEvent(raw);
      if (!token.ok)
        return skip(
          token.reason,
          token.reason === 'body_invalid' ? 400 : 401,
          'Invalid signed Canvas event.'
        );
      const envelope = claimsSchema.safeParse(token.claims);
      if (!envelope.success)
        return skip('payload_invalid', 400, 'Invalid Canvas event envelope.');
      const { metadata, body, exp, nbf } = envelope.data;
      if (
        metadata.root_account_uuid !== registration.data.rootAccountUuid ||
        (metadata.hostname && metadata.hostname !== registration.data.canvasDomain)
      ) {
        return skip(
          'identity_mismatch',
          403,
          'Canvas event root account or hostname does not match the registration.'
        );
      }
      // Some official job examples use a space and a compact numeric UTC offset.
      const occurred = Date.parse(metadata.event_time);
      const now = Date.now();
      if (!Number.isFinite(occurred))
        return skip('payload_invalid', 400, 'Invalid Canvas event time.');
      if (
        occurred < now - 3 * 60 * 60_000 ||
        occurred > now + 5 * 60_000 ||
        (exp !== undefined && exp * 1_000 < now - 5 * 60_000) ||
        (nbf !== undefined && nbf * 1_000 > now + 5 * 60_000)
      ) {
        return skip('timestamp_invalid', 401, 'Canvas event is outside the delivery window.');
      }
      const kind = bodyIds[metadata.event_name];
      if (!Object.hasOwn(bodyIds, metadata.event_name))
        return skip('type_unsupported', 200, 'Unsupported Canvas event type.');
      const resourceId = kind === 'course.id' ? getNestedId(body.course) : getId(body[kind!]);
      if (resourceId === null)
        return skip('payload_invalid', 400, 'Canvas event is missing its resource ID.');
      const eventId = createHash('sha256')
        .update(JSON.stringify([metadata, body]))
        .digest('hex');
      const event = {
        eventId,
        eventName: metadata.event_name,
        occurredAt: new Date(occurred).toISOString(),
        rootAccountUuid: metadata.root_account_uuid,
        rootAccountId: metadata.root_account_id,
        resourceId,
        courseId:
          getId(body.course_id) ??
          getNestedId(body.course) ??
          (metadata.context_type === 'Course' ? (metadata.context_id ?? null) : null),
        userId:
          getId(body.user_id) ??
          getNestedId(body.user) ??
          (metadata.event_name === 'quiz_submitted' ? (metadata.user_id ?? null) : null),
        data: body
      };
      return {
        events: [
          {
            payload: event,
            idempotencyKey: eventId,
            matchers: [matcher(registration.data.canvasDomain, registration.data.adminUserId)]
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx => {
    const client = createCanvasClient(ctx.auth, ctx.config);
    const userId = parseWithServiceError(
      numericId,
      (await client.getSelf()).id,
      'Canvas did not return the connected account user ID.'
    );
    return [matcher(client.domain, userId)];
  })
  .build();

export const liveEventTriggers = (Object.keys(families) as (keyof typeof families)[]).map(
  family =>
    SlateTrigger.create(spec, {
      key: `${family}_activity`,
      name: `Canvas ${family[0]!.toUpperCase()}${family.slice(1)} Activity`,
      description: `Receive Canvas Live Events for ${family}.`
    })
      .triggerGroup(liveEvents)
      .input(eventSchema)
      .output(eventSchema)
      .eventAttributes(['rootAccountId', 'courseId', 'resourceId', 'userId', 'eventName'])
      .matches(payload => {
        const event = eventSchema.safeParse(payload);
        return event.success && families[family].some(name => name === event.data.eventName);
      })
      .map(async ctx => ({
        type: ctx.input.eventName.replace(/_([^_]+)$/, '.$1'),
        id: ctx.input.eventId,
        output: ctx.input
      }))
      .build()
);
