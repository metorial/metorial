import { SlateTrigger, skipWebhook, triggerGroup, verifyHmacSignature } from 'slates';
import { z } from 'zod';
import { spec } from '../spec';
import {
  listMonitorTargets,
  monitorTypes,
  registerMonitorWebhook,
  registrationSchema,
  unregisterMonitorWebhook
} from './monitor-registration';

const objectSchema = z.record(z.string(), z.unknown());
const instant = z.iso.datetime({ offset: true });
const numericId = z.number().int().positive();
const baseMetadata = z.object({
  signalUuid: z.uuid(),
  signalName: z.string().nullish(),
  signalType: z.string(),
  articles: z.record(z.string(), objectSchema).nullish()
});
const matchesSchema = z.array(
  z
    .object({
      data: objectSchema,
      relatedArticleIds: z.array(z.string()).nullish()
    })
    .passthrough()
);
const briefingSchema = z.object({
  title: z.string(),
  content: z.string(),
  stories: z.record(z.string(), objectSchema).nullish(),
  xPosts: z.record(z.string(), objectSchema).nullish(),
  redditPosts: z.record(z.string(), objectSchema).nullish(),
  linkedInPosts: z.record(z.string(), objectSchema).nullish(),
  instagramPosts: z.record(z.string(), objectSchema).nullish(),
  tiktokPosts: z.record(z.string(), objectSchema).nullish(),
  podcastEpisodes: z.record(z.string(), objectSchema).nullish(),
  youtubeVideos: z.record(z.string(), objectSchema).nullish()
});
const envelopeSchema = z.object({
  signal_id: numericId,
  signal_notification_id: numericId,
  contact_point_notification_id: numericId,
  sent_at: instant,
  metadata: baseMetadata.passthrough()
});
const probeSchema = z
  .object({
    message: z.string(),
    signalId: z.unknown(),
    signalNotificationId: z.unknown(),
    contactPointNotificationId: z.unknown(),
    sentAt: instant,
    metadata: objectSchema
  })
  .refine(
    value =>
      'signalId' in value &&
      'signalNotificationId' in value &&
      'contactPointNotificationId' in value
  );
const outputBase = z.object({
  monitorId: z.uuid(),
  monitorName: z.string().nullish(),
  notificationId: numericId,
  sentAt: instant,
  articles: z.record(z.string(), objectSchema)
});
const matchOutput = outputBase.extend({ matches: matchesSchema });
const briefingOutput = outputBase.extend({ briefing: briefingSchema });
const eventSchema = outputBase.extend({
  monitorType: monitorTypes,
  matches: matchesSchema.optional(),
  briefing: briefingSchema.optional()
});
const idFor = (event: z.infer<typeof outputBase>) =>
  `${event.monitorId}:${event.notificationId}`;
const replayWindowMs = 5 * 60 * 1000;

export const monitorEvents = triggerGroup(spec, {
  key: 'monitor_events',
  name: 'Monitor Notifications',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: ctx =>
        listMonitorTargets(ctx.auth.token, ctx.input.pageToken, reason => ctx.warn(reason)),
      webhookRegister: ctx =>
        registerMonitorWebhook(ctx.auth.token, ctx.input, reason => ctx.warn(reason)),
      webhookUnregister: ctx =>
        unregisterMonitorWebhook(ctx.auth.token, ctx.input.webhookRegistrationPayload)
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `perigon_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registrationSchema.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('invalid_registration', 500);
      if (request.method !== 'POST')
        return reject('method_not_allowed', 405, { Allow: 'POST' });
      const signature = request.headers.get('Perigon-Signature');
      if (!signature) return reject('signature_missing', 401);
      const parts = /^t=(\d{13}),\s*v1=([a-f0-9]{64})$/.exec(signature);
      if (!parts) return reject('signature_malformed', 401);
      const [, timestamp, digest] = parts;
      if (!timestamp || !digest) return reject('signature_malformed', 401);
      if (Math.abs(Date.now() - Number(timestamp)) > replayWindowMs)
        return reject('signature_stale', 401);
      const raw = Buffer.from(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: saved.data.secret,
          payload: Buffer.concat([Buffer.from(`${timestamp}.`), raw]),
          signature: digest,
          digest: 'hex'
        })
      )
        return reject('signature_invalid', 401);

      let payload: unknown;
      try {
        payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return reject('invalid_json', 400);
      }
      const ack = { status: 200, body: '' };
      const envelope = envelopeSchema.safeParse(payload);
      if (!envelope.success) {
        // The dashboard sends a separately shaped, signed connectivity probe.
        if (probeSchema.safeParse(payload).success) return { events: [], response: ack };
        return reject('invalid_envelope', 400);
      }
      const { metadata, sent_at, signal_notification_id } = envelope.data;
      if (metadata.signalUuid !== saved.data.monitorId) return reject('monitor_mismatch', 403);
      // Classification can change without changing the registered monitor UUID.
      const monitorType = monitorTypes.safeParse(metadata.signalType);
      if (!monitorType.success) return reject('unsupported_type', 200);
      const base = {
        monitorId: metadata.signalUuid,
        monitorName: metadata.signalName,
        notificationId: signal_notification_id,
        sentAt: sent_at,
        monitorType: monitorType.data,
        articles: metadata.articles ?? {}
      };
      let event: z.infer<typeof eventSchema>;
      if (base.monitorType === 'TOPIC') {
        const briefing = briefingSchema.safeParse(metadata);
        if (!briefing.success) return reject('invalid_briefing', 400);
        event = { ...base, briefing: briefing.data };
      } else {
        const matches = matchesSchema.safeParse(metadata.events);
        if (!matches.success) return reject('invalid_matches', 400);
        event = { ...base, matches: matches.data };
      }
      return {
        // Automatic webhooks route via the monitor target subscription.
        events: [{ payload: event, matchers: [], idempotencyKey: idFor(event) }],
        response: ack
      };
    }
  })
  .routingMatchers(async () => []) // Automatic webhooks route via the monitor target subscription.
  .build();

function matchTrigger(
  monitorType: 'EVENT' | 'MENTIONS',
  key: string,
  name: string,
  description: string
) {
  const inputSchema = matchOutput.extend({ monitorType: z.literal(monitorType) });
  return SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(monitorEvents)
    .input(inputSchema)
    .output(matchOutput)
    .eventAttributes(['monitorId'])
    .matches(payload => inputSchema.safeParse(payload).success)
    .map(async ({ input: { monitorType, ...output } }) => ({
      id: idFor(output),
      type: `monitor.${monitorType.toLowerCase()}`,
      output
    }))
    .build();
}

const briefingInput = briefingOutput.extend({ monitorType: z.literal('TOPIC') });
const briefingReady = SlateTrigger.create(spec, {
  key: 'monitor_briefing_ready',
  name: 'Monitor Briefing Ready',
  description: 'Occurs when a Briefing monitor sends a scheduled briefing.'
})
  .triggerGroup(monitorEvents)
  .input(briefingInput)
  .output(briefingOutput)
  .eventAttributes(['monitorId'])
  .matches(payload => briefingInput.safeParse(payload).success)
  .map(async ({ input: { monitorType, ...output } }) => ({
    id: idFor(output),
    type: `monitor.${monitorType.toLowerCase()}`,
    output
  }))
  .build();

export const monitorTriggers = [
  matchTrigger(
    'EVENT',
    'monitor_event_detected',
    'Monitor Event Detected',
    'Occurs when an Event monitor sends a batch of detected events.'
  ),
  matchTrigger(
    'MENTIONS',
    'monitor_mentions_found',
    'Monitor Mentions Found',
    'Occurs when a Mentions monitor sends a batch of matched mentions.'
  ),
  briefingReady
];
