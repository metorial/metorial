import {
  createApiServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import {
  deliveryTokenDigest,
  deliveryTokenSchema,
  tldvWebhookMatcher
} from '../lib/webhook-identity';
import { spec } from '../spec';

const setupSchema = z.object({ deliveryToken: deliveryTokenSchema });
const tokenHeader = 'x-tldv-webhook-token';
const id = z.string().min(1);
const executedAt = z.string().datetime({ offset: true });
const person = z.object({ name: z.string(), email: z.string() });
const segment = z.object({
  speaker: z.string().nullish(),
  text: z.string(),
  startTime: z.number(),
  endTime: z.number()
});
const transcript = z.object({
  id,
  meetingId: id,
  data: z.union([
    z.array(segment),
    z.object({ transcript: z.string(), segments: z.array(segment) })
  ])
});
const meeting = z.object({
  id,
  name: z.string(),
  happenedAt: z.string().datetime({ offset: true }),
  organizer: person.nullish(),
  invitees: z.array(person).optional(),
  url: z.string().optional(),
  duration: z.number().optional(),
  template: z
    .union([z.string(), z.looseObject({ id, label: z.string().optional() })])
    .nullish(),
  extraProperties: z.record(z.string(), z.unknown()).nullish(),
  phoneNumber: z.string().nullish(),
  metadata: z.record(z.string(), z.unknown()).nullish(),
  notes: z.looseObject({}).nullish(),
  transcript: transcript.nullish()
});
const base = z.object({ id, executedAt });
const meetingEvent = base.extend({ event: z.literal('MeetingReady'), data: meeting });
const transcriptEvent = base.extend({ event: z.literal('TranscriptReady'), data: transcript });
const eventSchema = z.discriminatedUnion('event', [meetingEvent, transcriptEvent]);
const meetingOutput = z.object({ meetingId: id, executedAt, meeting });
const transcriptOutput = z.object({ meetingId: id, transcriptId: id, executedAt, transcript });

// https://support.tldv.io/en/articles/15416775-webhooks
// https://doc.tldv.io/index.html
export const meetingEvents = triggerGroup(spec, {
  key: 'meeting_events',
  name: 'Meeting Events',
  description: 'Receive notifications when a tl;dv meeting or transcript is ready.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: setupSchema,
      fullConfigSchema: setupSchema,
      setup: async ctx => ({
        webhookSetupDocument: [
          '1. Generate a unique token of 64 random lowercase hexadecimal characters. Enter it here and on the tl;dv connection for this same webhook scope. Do not reuse the tl;dv API key as the delivery token.',
          '2. Finish this setup before saving or testing the endpoint in tl;dv. An endpoint awaiting setup rejects deliveries.',
          '3. In tl;dv, open **Settings → Webhooks → Configure New Webhook**. Choose the user, team, or organization scope you are authorized to share and select **MeetingReady**, **TranscriptReady**, or both.',
          `4. Use this HTTPS endpoint: \`${ctx.input.webhookUrl}\`. Add the custom header \`${tokenHeader}\` with the exact delivery token from step 1, then save and activate.`,
          '5. To stop deliveries, deactivate or delete the webhook in tl;dv. Only enable the optional transcript in MeetingReady if you need it; it makes the request much larger.'
        ].join('\n'),
        partialWebhookRegistrationPayload: {}
      }),
      finish: async ctx => {
        const parsed = setupSchema.safeParse({
          ...ctx.input.partialWebhookRegistrationPayload,
          ...ctx.input.userWebhookRegistrationPayload
        });
        if (!parsed.success)
          throw createApiServiceError(
            'Enter the 64-character hexadecimal webhook delivery token.'
          );
        return { webhookRegistrationPayload: parsed.data };
      }
    },
    process: async ctx => {
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn(`tldv_webhook_${reason}`);
        return skipWebhook(`tldv_webhook_${reason}`, { status, body: '', headers });
      };
      const saved = setupSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST') return skip('method_not_allowed', 405, { Allow: 'POST' });
      const token = deliveryTokenSchema.safeParse(request.headers.get(tokenHeader));
      if (!token.success) return skip('delivery_token_missing_or_invalid', 401);
      // The service documents custom headers, not signed bodies or signed timestamps.
      // Only a secret unique to this setup identifies the registration.
      if (!timingSafeStringEqual(saved.data.deliveryToken, token.data))
        return skip('wrong_registration', 403);
      let raw: unknown;
      try {
        raw = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return skip('body_invalid', 400);
      }
      const tag = z.object({ event: z.string().min(1) }).safeParse(raw);
      if (!tag.success) return skip('payload_invalid', 400);
      if (tag.data.event !== 'MeetingReady' && tag.data.event !== 'TranscriptReady')
        return skip('unsupported_event', 200);
      const parsed = eventSchema.safeParse(raw);
      if (!parsed.success) return skip('payload_invalid', 400);
      return {
        events: [
          {
            payload: parsed.data,
            matchers: [tldvWebhookMatcher(deliveryTokenDigest(saved.data.deliveryToken))],
            idempotencyKey: parsed.data.id
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx =>
    ctx.auth.webhookTokenDigest ? [tldvWebhookMatcher(ctx.auth.webhookTokenDigest)] : []
  )
  .build();

export const meetingTriggers = [
  SlateTrigger.create(spec, { key: 'meeting_ready', name: 'Meeting Ready' })
    .triggerGroup(meetingEvents)
    .input(meetingEvent)
    .output(meetingOutput)
    .eventAttributes(['meetingId'])
    .matches(payload => meetingEvent.safeParse(payload).success)
    .map(async ({ input }) => ({
      type: 'meeting.ready',
      id: input.id,
      output: { meetingId: input.data.id, executedAt: input.executedAt, meeting: input.data }
    }))
    .build(),
  SlateTrigger.create(spec, { key: 'transcript_ready', name: 'Transcript Ready' })
    .triggerGroup(meetingEvents)
    .input(transcriptEvent)
    .output(transcriptOutput)
    .eventAttributes(['meetingId', 'transcriptId'])
    .matches(payload => transcriptEvent.safeParse(payload).success)
    .map(async ({ input }) => ({
      type: 'transcript.ready',
      id: input.id,
      output: {
        meetingId: input.data.meetingId,
        transcriptId: input.data.id,
        executedAt: input.executedAt,
        transcript: input.data
      }
    }))
    .build()
];
