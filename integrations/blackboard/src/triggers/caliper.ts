import {
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { caliperKeySchema, caliperMatcher } from '../lib/caliper-identity';
import { spec } from '../spec';

let registrationSchema = z.object({
  apiKey: caliperKeySchema.describe('Unique API key generated for this Caliper Event Store.'),
  sensorId: z
    .string()
    .trim()
    .min(1)
    .max(512)
    .optional()
    .describe('Optional expected sensor identifier from a Blackboard Caliper envelope.')
});
let timestamp = z.string().datetime({ offset: true });
let id = z.string().min(1).max(512);
let referenceObject = z.object({
  id,
  extensions: z
    .object({
      'bb:user.id': id.nullish(),
      'bb:course.id': id.nullish(),
      'bb:contentId': id.nullish()
    })
    .nullish()
});
let reference = z
  .union([id, referenceObject])
  .transform(value =>
    typeof value === 'string' ? { id: value, extensions: undefined } : value
  );
let course = referenceObject.extend({
  courseNumber: z.string().optional()
});
let eventHeader = z.object({ type: z.string().min(1) });
let envelopeSchema = z.object({
  sensor: id,
  sendTime: timestamp,
  dataVersion: z.string().min(1),
  data: z.array(z.unknown())
});
let upstreamSchema = z.object({
  id,
  type: z.enum(['AssignableEvent', 'AssessmentEvent']),
  action: z.enum(['Started', 'Submitted', 'Completed']),
  eventTime: timestamp,
  actor: reference,
  object: reference,
  generated: reference.nullish(),
  group: course.extend({ subOrganizationOf: course.optional() }).nullish()
});
let outputSchema = z.object({
  eventId: id,
  sensor: id,
  eventType: upstreamSchema.shape.type,
  action: upstreamSchema.shape.action,
  eventTime: timestamp,
  actorId: id,
  objectId: id,
  attemptId: id.optional(),
  courseId: id.optional(),
  courseNumber: z.string().optional(),
  learnUserId: id.optional().describe('Blackboard Learn REST user ID, when provided.'),
  learnCourseId: id.optional().describe('Blackboard Learn REST course ID, when provided.'),
  learnContentId: id.optional().describe('Blackboard Learn REST content ID, when provided.')
});
let eventKey = (event: z.infer<typeof outputSchema>) =>
  JSON.stringify([event.sensor, event.eventId]);

export let caliper = triggerGroup(spec, {
  key: 'caliper',
  name: 'Blackboard Learn Activity',
  description:
    'Receive assignment and assessment activity from a Blackboard Learn Caliper Event Store.',
  eventSchema: outputSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registrationSchema,
      fullConfigSchema: registrationSchema,
      setup: async ctx => ({
        partialWebhookRegistrationPayload: {},
        webhookSetupDocument: [
          '1. As a Learn system administrator, open Installed Tools → Telemetry → Settings → Caliper Event Stores.',
          '2. Generate a unique API key for this Event Store. Enter it here and on the authorized Blackboard Client Credentials connection. If you have an existing Caliper sample, you can also enter its sensor identifier.',
          `3. Complete this setup before enabling the Event Store. For Service URL, use ${ctx.input.webhookUrl}. The URL does not accept requests until setup is complete.`,
          '4. Use a small Event Batch Size. Set the store to Active and submit.'
        ].join('\n')
      }),
      finish: async ctx => ({
        webhookRegistrationPayload: parseWithServiceError(
          registrationSchema,
          {
            ...ctx.input.partialWebhookRegistrationPayload,
            ...ctx.input.userWebhookRegistrationPayload
          },
          'Enter a valid Blackboard Caliper Event Store API key.'
        )
      })
    },
    process: async ctx => {
      let reject = (status: number, code: string, body: string) => {
        let reason = `blackboard_webhook_${code}`;
        if (status >= 400) ctx.warn({ reason, message: body });
        else ctx.info({ reason, message: body });
        return skipWebhook(reason, {
          status,
          body,
          ...(status === 405 && { headers: { Allow: 'POST' } })
        });
      };
      let registration = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!registration.success)
        return reject(500, 'registration_invalid', 'Invalid registration.');
      let { request } = ctx.input;
      if (request.method !== 'POST')
        return reject(405, 'method_not_allowed', 'POST required.');
      // The store key arrives in Authorization, bare or as a bearer token. The body is not signed.
      let token = request.headers.get('authorization')?.replace(/^Bearer +/i, '');
      if (!timingSafeStringEqual(registration.data.apiKey, token))
        return reject(401, 'authorization_invalid', 'Invalid Event Store authorization.');

      let body: unknown;
      try {
        body = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return reject(400, 'body_invalid', 'Invalid JSON body.');
      }
      let envelope = envelopeSchema.safeParse(body);
      if (!envelope.success)
        return reject(400, 'payload_invalid', 'Invalid Caliper envelope.');
      let { sensor, data } = envelope.data;
      if (registration.data.sensorId && registration.data.sensorId !== sensor)
        return reject(
          403,
          'sensor_mismatch',
          'Caliper sensor does not match the registration.'
        );

      let matchers = [caliperMatcher(registration.data.apiKey)];
      let events = new Map<
        string,
        {
          payload: z.infer<typeof outputSchema>;
          matchers: typeof matchers;
          idempotencyKey: string;
        }
      >();
      for (let item of data) {
        let header = eventHeader.safeParse(item);
        if (!header.success) return reject(400, 'payload_invalid', 'Invalid Caliper event.');
        if (!upstreamSchema.shape.type.safeParse(header.data.type).success) continue;
        let action = z.object({ action: z.string().min(1) }).safeParse(item);
        if (!action.success)
          return reject(400, 'payload_invalid', 'Missing Caliper activity action.');
        if (!upstreamSchema.shape.action.safeParse(action.data.action).success) continue;
        let event = upstreamSchema.safeParse(item);
        if (!event.success)
          return reject(400, 'payload_invalid', 'Invalid Caliper activity event.');
        let row = event.data;
        // Group assignments carry the course one level below the course section.
        let group = row.group?.subOrganizationOf ?? row.group;
        let payload = {
          eventId: row.id,
          sensor,
          eventType: row.type,
          action: row.action,
          eventTime: row.eventTime,
          actorId: row.actor.id,
          objectId: row.object.id,
          attemptId: row.generated?.id,
          courseId: group?.id,
          courseNumber: group?.courseNumber,
          learnUserId: row.actor.extensions?.['bb:user.id'] ?? undefined,
          learnCourseId: group?.extensions?.['bb:course.id'] ?? undefined,
          learnContentId: row.object.extensions?.['bb:contentId'] ?? undefined
        };
        let key = eventKey(payload);
        events.set(key, { payload, matchers, idempotencyKey: key });
      }
      if (events.size === 0) return reject(200, 'event_unsupported', '');
      return { events: [...events.values()], response: { status: 200, body: '' } };
    }
  })
  .routingMatchers(async ({ auth }) =>
    auth.caliperStore ? [{ caliperStore: auth.caliperStore }] : []
  )
  .build();

let activityTrigger = (
  key: string,
  name: string,
  type: z.infer<typeof upstreamSchema.shape.type>,
  family: string
) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(caliper)
    .input(outputSchema)
    .output(outputSchema)
    .authMethods(['client_credentials'])
    .eventAttributes(['courseId', 'objectId', 'learnCourseId', 'learnContentId', 'action'])
    .matches(payload => {
      let parsed = outputSchema.safeParse(payload);
      return parsed.success && parsed.data.eventType === type;
    })
    .map(async ({ input }) => ({
      id: eventKey(input),
      type: `${family}.${input.action.toLowerCase()}`,
      output: input
    }))
    .build();

export let assignmentActivity = activityTrigger(
  'assignment_activity',
  'Assignment Activity',
  'AssignableEvent',
  'assignment'
);
export let assessmentActivity = activityTrigger(
  'assessment_activity',
  'Assessment Activity',
  'AssessmentEvent',
  'assessment'
);
