import { Buffer } from 'node:buffer';
import {
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const registration = z.object({
  organizationId: z
    .string()
    .regex(/^\d+$/)
    .describe('ID of the organization that owns the webhook endpoint.'),
  signingSecret: z
    .string()
    .startsWith('whsec_')
    .describe('Signing secret shown once when the webhook endpoint is created.')
});
const readyTypes = ['meeting.transcript_ready', 'meeting.summary_ready'] as const;
const statusTypes = [
  'meeting.recording_started',
  'meeting.recording_completed',
  'meeting.failed',
  'meeting.cancelled'
] as const;
const eventType = z.enum([...readyTypes, ...statusTypes]);
const meetingSchema = z.looseObject({
  id: z.string(),
  status: z.string().nullish(),
  meeting_url: z.string().nullish(),
  join_at: z.string().nullish(),
  language: z.string().nullish(),
  transcription_id: z.string().nullish(),
  summary: z.string().nullish(),
  reason: z.string().nullish(),
  participants: z
    .array(z.looseObject({ email: z.string().nullish(), name: z.string().nullish() }))
    .nullish(),
  metadata: z.record(z.string(), z.unknown()).nullish()
});
const envelope = z.object({
  id: z.string(),
  type: z.string(),
  created_at: z.string(),
  data: z.object({ object: z.unknown() })
});
// The transcript is left out of events because it can be very large.
const payloadSchema = z.object({
  eventId: z.string(),
  eventType,
  createdAt: z.string(),
  meetingId: z.string(),
  status: z.string().nullable(),
  meetingUrl: z.string().nullable(),
  joinAt: z.string().nullable(),
  language: z.string().nullable(),
  transcriptionId: z.string().nullable(),
  summary: z.string().nullable(),
  failureReason: z.string().nullable(),
  participants: z.array(
    z.object({ email: z.string().nullable(), name: z.string().nullable() })
  ),
  metadata: z.record(z.string(), z.unknown())
});

export const meetingEvents = triggerGroup(spec, {
  key: 'meeting_events',
  name: 'Meeting Events',
  eventSchema: payloadSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registration,
      fullConfigSchema: registration,
      async setup({ input }) {
        return {
          webhookSetupDocument: [
            '1. In Happy Scribe, an organization administrator opens **Settings → Webhooks** and adds an endpoint.',
            `2. Use \`${input.webhookUrl}\` as the URL and choose the meeting events to receive.`,
            '3. Copy the signing secret, which starts with `whsec_` and is shown only once.',
            '4. Enter it here together with the organization ID. The list_organizations tool shows the ID.',
            'To stop deliveries, delete the endpoint in Happy Scribe.'
          ].join('\n\n'),
          partialWebhookRegistrationPayload: {}
        };
      },
      async finish({ input }) {
        return {
          webhookRegistrationPayload: parseWithServiceError(
            registration,
            {
              ...input.partialWebhookRegistrationPayload,
              ...input.userWebhookRegistrationPayload
            },
            'Enter the numeric organization ID and the whsec_ signing secret.'
          )
        };
      }
    },
    async process(ctx) {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `happy_scribe_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const signature = /^t=(\d+),v1=([a-f0-9]{64})$/.exec(
        request.headers.get('x-happyscribe-signature') ?? ''
      );
      if (!signature) return skip('signature_invalid', 401);
      const [, timestamp = '', digest = ''] = signature;
      if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300)
        return skip('signature_stale', 401);
      const raw = Buffer.from(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: saved.data.signingSecret,
          signature: digest,
          payload: Buffer.concat([Buffer.from(`${timestamp}.`), raw]),
          digest: 'hex'
        })
      )
        return skip('signature_invalid', 401);
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('json_invalid', 400);
      }
      const event = envelope.safeParse(body);
      if (!event.success) return skip('envelope_invalid', 400);
      const type = eventType.safeParse(event.data.type);
      if (!type.success) return skip('event_unsupported', 200);
      const meeting = meetingSchema.safeParse(event.data.data.object);
      if (!meeting.success) return skip('event_invalid', 400);
      const value = meeting.data;
      return {
        events: [
          {
            payload: {
              eventId: event.data.id,
              eventType: type.data,
              createdAt: event.data.created_at,
              meetingId: value.id,
              status: value.status ?? null,
              meetingUrl: value.meeting_url ?? null,
              joinAt: value.join_at ?? null,
              language: value.language ?? null,
              transcriptionId: value.transcription_id ?? null,
              summary: value.summary ?? null,
              failureReason: value.reason ?? null,
              participants: (value.participants ?? []).map(person => ({
                email: person.email ?? null,
                name: person.name ?? null
              })),
              metadata: value.metadata ?? {}
            },
            matchers: [{ organizationId: saved.data.organizationId }],
            idempotencyKey: event.data.id
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx =>
    (await new Client(ctx.auth).listOrganizations()).map(organization => ({
      organizationId: String(organization.id)
    }))
  )
  .build();

const meetingTrigger = (
  key: string,
  name: string,
  description: string,
  types: readonly string[]
) =>
  SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(meetingEvents)
    .input(payloadSchema)
    .output(payloadSchema)
    .eventAttributes(['meetingId', 'eventType'])
    .matches(value => types.includes(payloadSchema.safeParse(value).data?.eventType ?? ''))
    .map(async ({ input }) => ({ type: input.eventType, id: input.eventId, output: input }))
    .build();

export const meetingResultsReady = meetingTrigger(
  'meeting_results_ready',
  'Meeting Transcript or Summary Ready',
  'The notetaker finished a meeting transcript or summary.',
  readyTypes
);

export const meetingStatusChanged = meetingTrigger(
  'meeting_status_changed',
  'Meeting Status Changed',
  'A notetaker recording started, completed, failed, or was cancelled.',
  statusTypes
);
