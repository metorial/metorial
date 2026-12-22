import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client, type ClientConfig } from '../lib/client';
import { spec } from '../spec';

const eventNames = [
  'course.created',
  'course.generated',
  'course.commenced',
  'course.completed',
  'quiz.completed',
  'quiz.failed',
  'migration.progress',
  'migration.completed'
] as const;
const eventType = z.enum(eventNames);
type EventType = z.infer<typeof eventType>;
const id = z.number().int().positive();
const text = z.string().min(1);
const urlSchema = z.url({ protocol: /^https$/ }).refine(url => {
  const parsed = new URL(url);
  return !parsed.username && !parsed.password && !parsed.hash;
});
const dataMode = z.enum(['production', 'test']);
const dataModes = ['production', 'test'] as const;
const target = z.object({ workspaceId: id });
const registration = target.extend({
  endpointId: id,
  credentialHash: z.hash('sha256'),
  secret: text,
  events: z.array(eventType).min(1)
});
const created = z.object({
  id,
  url: urlSchema,
  events: z.array(text),
  dataModes: z.array(dataMode),
  enabled: z.literal(true),
  secret: text
});
const listing = z.object({
  events: z.array(text),
  endpoints: z.array(z.object({ id, url: text }))
});
const eventData = z.record(z.string(), z.unknown());
const envelope = z.object({
  id: z.uuid(),
  type: text,
  occurredAt: z.iso.datetime({ offset: true }),
  workspaceId: id,
  testMode: z.boolean().optional(),
  data: eventData
});
const eventSchema = envelope.extend({
  type: eventType,
  testMode: z.boolean(),
  deliveryId: z.uuid()
});
const outputSchema = eventSchema.omit({ id: true, type: true }).extend({
  eventId: envelope.shape.id,
  courseId: id.optional(),
  trackingId: id.optional(),
  migrationId: text.optional()
});
const course = z.object({ id });
const tracking = z.object({ id });
const courseData = z.object({ course });
const trackingData = courseData.extend({ tracking });
const migrationData = z.object({ id: text, status: text });
const quizData = z.object({ score: z.number(), passed: z.boolean() });

const validData = (type: EventType, data: unknown): boolean => {
  switch (type) {
    case 'course.created':
      return courseData.safeParse(data).success;
    case 'course.generated':
      return courseData.extend({ screenCount: z.number().int().nonnegative() }).safeParse(data)
        .success;
    case 'course.commenced':
    case 'course.completed':
      return trackingData.safeParse(data).success;
    case 'quiz.completed':
    case 'quiz.failed':
      return quizData.safeParse(data).data?.passed === (type === 'quiz.completed');
    case 'migration.progress':
      return migrationData.extend({ item: eventData }).safeParse(data).success;
    case 'migration.completed':
      return migrationData.safeParse(data).success;
  }
};

const workspace = (auth: ClientConfig) => {
  if (auth.authScheme !== 'workspace') return null;
  const match = /^COASSEMBLE:([1-9]\d*):\S+$/.exec(auth.token);
  return parseWithServiceError(
    id,
    Number(match?.[1]),
    'Reconnect using the full Coassemble API key.'
  );
};
const credentialHash = (token: string) => createHash('sha256').update(token).digest('hex');
const targetIdentifier = (workspaceId: number) => `workspace:${workspaceId}`;
const getEndpoints = async (client: Client) =>
  parseWithServiceError(
    listing,
    await client.listWebhookEndpoints(),
    'Coassemble returned an invalid webhook list.'
  );
const assertDeleted = (result: unknown) =>
  parseWithServiceError(
    z.object({ success: z.literal(true) }),
    result,
    'Coassemble did not confirm webhook removal.'
  );
const reconcileFailedCreate = async (
  client: Client,
  before: z.infer<typeof listing>,
  url: string,
  reportedId?: number
) => {
  const baseline = new Set(before.endpoints.map(endpoint => endpoint.id));
  const { endpoints } = await getEndpoints(client);
  const candidates = endpoints.filter(
    endpoint =>
      endpoint.url === url &&
      !baseline.has(endpoint.id) &&
      (reportedId === undefined || endpoint.id === reportedId)
  );
  const [candidate] = candidates;
  if (!candidate || candidates.length !== 1)
    throw createApiServiceError('No unique new endpoint matched the Coassemble callback URL.');
  assertDeleted(await client.deleteWebhookEndpoint(candidate.id));
};
const sameSet = (actual: readonly string[], expected: readonly string[]) =>
  actual.length === expected.length && expected.every(item => actual.includes(item));
const ack = { status: 200, body: '' };
const reject = (reason: string, status: number) =>
  skipWebhook(`coassemble_webhook_${reason}`, {
    status,
    body: '',
    ...(status === 405 ? { headers: { Allow: 'POST' } } : {})
  });

// https://developers.coassemble.com/api/webhooks and https://developers.coassemble.com/webhooks
export const events = triggerGroup(spec, {
  key: 'events',
  name: 'Coassemble Events',
  description: 'Receives course, quiz, and migration events from Coassemble.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ({ auth, input }) => {
        if (input.pageToken !== null)
          throw createApiServiceError('Invalid Coassemble webhook page token.');
        const workspaceId = workspace(auth);
        if (workspaceId === null) return { targets: [], nextPageToken: null };
        try {
          const available = await getEndpoints(new Client(auth));
          if (!eventNames.some(type => available.events.includes(type)))
            return { targets: [], nextPageToken: null };
        } catch (error) {
          const status = getUpstreamErrorStatus(error);
          if (status === 403 || status === 404) return { targets: [], nextPageToken: null };
          throw error;
        }
        return {
          targets: [
            {
              webhookTargetIdentifier: targetIdentifier(workspaceId),
              webhookTargetPayload: { workspaceId },
              name: `Coassemble workspace ${workspaceId}`,
              metadata: { workspaceId },
              // Client-locked and full-workspace keys carry the same workspace ID but different visibility.
              targetOwnership: 'single_user'
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const { auth, input } = ctx;
        const { workspaceId } = parseWithServiceError(
          target,
          input.webhookTargetPayload,
          'Invalid Coassemble webhook target.'
        );
        if (
          workspace(auth) !== workspaceId ||
          input.webhookTargetIdentifier !== targetIdentifier(workspaceId)
        )
          throw createApiServiceError(
            'The Coassemble credential does not match the webhook target.'
          );
        const url = new URL(
          parseWithServiceError(
            urlSchema,
            input.webhookUrl,
            'Coassemble requires an HTTPS webhook URL.'
          )
        ).href;
        const client = new Client(auth);
        const available = await getEndpoints(client);
        const subscribed = eventNames.filter(type => available.events.includes(type));
        if (!subscribed.length)
          throw createApiServiceError('No supported Coassemble webhook events are available.');
        const rollback = async (reportedId?: number) => {
          try {
            await reconcileFailedCreate(client, available, url, reportedId);
          } catch {
            ctx.warn({
              message:
                'Coassemble did not confirm rollback of the failed webhook registration.'
            });
            throw createApiServiceError(
              'Coassemble webhook registration failed and rollback could not be confirmed.'
            );
          }
        };
        let raw: unknown;
        try {
          raw = await client.createWebhookEndpoint({
            url,
            enabled: true,
            events: subscribed,
            dataModes: [...dataModes]
          });
        } catch (error) {
          await rollback();
          throw error;
        }
        const result = created.safeParse(raw);
        if (
          !result.success ||
          new URL(result.data.url).href !== url ||
          available.endpoints.some(endpoint => endpoint.id === result.data.id) ||
          !sameSet(result.data.events, subscribed) ||
          !sameSet(result.data.dataModes, dataModes)
        ) {
          await rollback(z.object({ id }).safeParse(raw).data?.id);
          throw createApiServiceError('Coassemble returned an invalid webhook configuration.');
        }
        return {
          webhookRegistrationIdentifier: String(result.data.id),
          webhookRegistrationPayload: {
            workspaceId,
            endpointId: result.data.id,
            credentialHash: credentialHash(auth.token),
            secret: result.data.secret,
            events: subscribed
          }
        };
      },
      webhookUnregister: async ({ auth, input }) => {
        const saved = parseWithServiceError(
          registration,
          input.webhookRegistrationPayload,
          'Invalid saved Coassemble webhook.'
        );
        if (workspace(auth) !== saved.workspaceId)
          throw createApiServiceError(
            'The Coassemble credential does not match the saved webhook.'
          );
        const client = new Client(auth);
        try {
          assertDeleted(await client.deleteWebhookEndpoint(saved.endpointId));
        } catch (error) {
          // A different key in the same workspace may be client-locked; its list cannot confirm absence.
          if (
            getUpstreamErrorStatus(error) !== 404 ||
            credentialHash(auth.token) !== saved.credentialHash
          )
            throw error;
          if (
            (await getEndpoints(client)).endpoints.some(
              endpoint => endpoint.id === saved.endpointId
            )
          )
            throw error;
        }
      }
    },
    process: async ({ input: { request, webhookRegistrationPayload } }) => {
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST') return reject('method_invalid', 405);
      const signature = request.headers.get('x-coassemble-signature');
      const timestamp = request.headers.get('x-coassemble-timestamp');
      if (!signature || !timestamp) return reject('signature_missing', 401);
      if (!/^sha256=[a-f0-9]{64}$/.test(signature) || !/^\d{1,12}$/.test(timestamp))
        return reject('signature_invalid', 401);
      // The documentation does not specify whether retries refresh the signature timestamp.
      // Allow the full published 8.5-hour retry schedule plus 30 minutes of slack.
      const age = Date.now() / 1000 - Number(timestamp);
      if (age < -300 || age > 9 * 3600) return reject('timestamp_stale', 401);
      const bytes = Buffer.from(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: saved.data.secret,
          signature,
          payload: Buffer.concat([Buffer.from(`${timestamp}.`), bytes]),
          digest: 'hex',
          prefix: 'sha256='
        })
      )
        return reject('signature_invalid', 401);

      let raw: unknown;
      try {
        raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      } catch {
        return reject('body_invalid', 400);
      }
      const parsed = envelope.safeParse(raw);
      const deliveryId = z.uuid().safeParse(request.headers.get('x-coassemble-delivery'));
      if (!parsed.success || !deliveryId.success) return reject('envelope_invalid', 400);
      const event = parsed.data;
      if (event.workspaceId !== saved.data.workspaceId)
        return reject('workspace_mismatch', 403);
      if (request.headers.get('x-coassemble-event') !== event.type)
        return reject('event_header_mismatch', 400);
      if (event.testMode === undefined)
        return skipWebhook('coassemble_webhook_mode_unclassified', ack);
      if (request.headers.get('x-coassemble-test-mode') !== String(event.testMode))
        return reject('mode_mismatch', 400);
      if (event.testMode && event.data.test === true) return { response: ack, events: [] };
      const type = eventType.safeParse(event.type);
      if (!type.success || !saved.data.events.includes(type.data))
        return skipWebhook('coassemble_webhook_event_unsupported', ack);
      if (!validData(type.data, event.data)) return reject('event_invalid', 400);

      // The envelope ID is signed; using it prevents a changed unsigned delivery header from evading deduplication.
      return {
        response: ack,
        events: [
          {
            idempotencyKey: event.id,
            matchers: [], // Automatic groups are routed by target subscription.
            payload: {
              ...event,
              type: type.data,
              testMode: event.testMode,
              deliveryId: deliveryId.data
            }
          }
        ]
      };
    }
  })
  .routingMatchers(async () => []) // Automatic groups are routed by target subscription.
  .build();

const makeTrigger = (type: EventType, name: string, description: string) =>
  SlateTrigger.create(spec, { key: type.replace('.', '_'), name, description })
    .triggerGroup(events)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['workspaceId', 'courseId', 'trackingId', 'migrationId', 'testMode'])
    .matches(value => {
      const event = eventSchema.safeParse(value);
      return event.success && event.data.type === type && validData(type, event.data.data);
    })
    .map(async ({ input: { id: eventId, type, ...data } }) => ({
      type,
      id: eventId,
      output: {
        ...data,
        eventId,
        courseId: course.safeParse(data.data.course).data?.id,
        trackingId: tracking.safeParse(data.data.tracking).data?.id,
        migrationId: type.startsWith('migration.')
          ? migrationData.safeParse(data.data).data?.id
          : undefined
      }
    }))
    .build();

export const eventTriggers = [
  makeTrigger('course.created', 'Course Created', 'A new course was created.'),
  makeTrigger(
    'course.generated',
    'Course Generated',
    'An AI course build completed successfully.'
  ),
  makeTrigger(
    'course.commenced',
    'Course Commenced',
    'A learner first commenced a course tracking record.'
  ),
  makeTrigger(
    'course.completed',
    'Course Completed',
    'A learner first completed a course tracking record.'
  ),
  makeTrigger(
    'quiz.completed',
    'Quiz Completed',
    'A learner passed or finished an unscored standalone quiz.'
  ),
  makeTrigger('quiz.failed', 'Quiz Failed', 'A learner failed a scored standalone quiz.'),
  makeTrigger(
    'migration.progress',
    'Migration Progress',
    'One course in a Classic migration batch finished.'
  ),
  makeTrigger(
    'migration.completed',
    'Migration Completed',
    'A Classic migration batch finished.'
  )
];
