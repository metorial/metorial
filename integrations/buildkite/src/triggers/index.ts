import { SlateTrigger, skipWebhook, triggerGroup, verifyHmacSignature } from 'slates';
import { z } from 'zod';
import { spec } from '../spec';
import {
  hookEvents,
  listTargets,
  registerHook,
  registrationSchema,
  unregisterHook
} from './registration';

const typeSchema = z.enum(hookEvents);
const uuid = z.uuid();
const bodySchema = z.looseObject({
  event: typeSchema,
  pipeline: z.looseObject({ id: uuid, slug: z.string().min(1) }),
  build: z.looseObject({
    id: uuid,
    number: z.number().int().positive(),
    state: z.string().min(1),
    branch: z.string().nullish(),
    web_url: z.string(),
    created_at: z.string(),
    started_at: z.string().nullish(),
    finished_at: z.string().nullish(),
    blocked: z.boolean().optional(),
    cancel_reason: z.string().nullish()
  })
});
const eventSchema = z.object({
  id: z.string().min(1),
  event: typeSchema,
  pipelineId: uuid,
  pipelineSlug: z.string().min(1),
  buildId: uuid,
  buildNumber: z.number().int().positive(),
  state: z.string().min(1),
  branch: z.string().nullable(),
  url: z.string(),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  blocked: z.boolean(),
  cancelReason: z.string().nullable()
});
const pingSchema = z.object({
  event: z.literal('ping'),
  service: z.object({ id: uuid }),
  organization: z.object({ id: uuid })
});
const signatureFormat = /^timestamp=(\d{1,12}),\s*signature=([a-f0-9]{64})$/;

export const buildEvents = triggerGroup(spec, {
  key: 'build_events',
  name: 'Buildkite Build Events',
  description: 'Watch when Buildkite pipeline builds are scheduled, running, or finished.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: ctx =>
        listTargets(ctx.auth.token, ctx.input.pageToken, entry => ctx.warn(entry)),
      webhookRegister: ctx => registerHook(ctx.auth.token, ctx.input),
      webhookUnregister: async ctx => {
        await unregisterHook(ctx.auth.token, ctx.input.webhookRegistrationPayload);
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (status: number, code: string, body: string) => {
        const reason = `buildkite_webhook_${code}`;
        if (status >= 400) ctx.warn({ reason, message: body });
        else ctx.info({ reason, message: body });
        return skipWebhook(reason, {
          status,
          body,
          ...(status === 405 && { headers: { Allow: 'POST' } })
        });
      };
      const saved = registrationSchema.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip(500, 'registration_invalid', 'Invalid registration.');
      if (request.method !== 'POST') return skip(405, 'method_not_allowed', 'POST required.');
      const raw = Buffer.from(await request.arrayBuffer());
      const signature = signatureFormat.exec(
        request.headers.get('x-buildkite-signature') ?? ''
      );
      const timestamp = signature?.[1];
      const digest = signature?.[2];
      if (
        !timestamp ||
        !digest ||
        !verifyHmacSignature({
          secret: saved.data.secret,
          payload: Buffer.concat([Buffer.from(`${timestamp}.`), raw]),
          signature: digest,
          digest: 'hex'
        })
      )
        return skip(401, 'signature_invalid', 'Invalid Buildkite signature.');
      if (Math.abs(Date.now() - Number(timestamp) * 1000) > 300_000)
        return skip(
          401,
          'timestamp_stale',
          'Buildkite signature timestamp is outside the five-minute window.'
        );
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip(400, 'json_invalid', 'Invalid webhook JSON.');
      }
      const headerEvent = request.headers.get('x-buildkite-event');
      const envelope = z.object({ event: z.string().min(1) }).safeParse(body);
      if (!envelope.success || headerEvent !== envelope.data.event)
        return skip(
          400,
          'event_mismatch',
          'Buildkite event header does not match the signed payload.'
        );
      if (headerEvent === 'ping') {
        const ping = pingSchema.safeParse(body);
        if (!ping.success) return skip(400, 'ping_invalid', 'Invalid Buildkite ping.');
        if (
          ping.data.service.id !== saved.data.serviceId ||
          ping.data.organization.id !== saved.data.organizationId
        )
          return skip(
            403,
            'ping_mismatch',
            'Buildkite notification service or organization does not match.'
          );
        return { events: [], response: { status: 200, body: '' } };
      }
      if (!typeSchema.safeParse(headerEvent).success)
        return skip(200, 'event_unsupported', 'Unsupported Buildkite event.');
      const parsed = bodySchema.safeParse(body);
      if (!parsed.success)
        return skip(400, 'payload_invalid', 'Invalid Buildkite build event.');
      const { build, event, pipeline } = parsed.data;
      if (pipeline.id !== saved.data.pipelineId)
        return skip(403, 'pipeline_mismatch', 'Buildkite pipeline does not match.');
      // Buildkite does not document a delivery ID. Use the build phase and its provider timestamp.
      const phaseTime =
        event === 'build.finished'
          ? build.finished_at
          : event === 'build.running'
            ? build.started_at
            : build.created_at;
      const id = JSON.stringify([
        build.id,
        event,
        phaseTime ?? null,
        event === 'build.finished' && Boolean(build.blocked)
      ]);
      return {
        events: [
          {
            // Automatic groups are routed by target subscriptions.
            matchers: [],
            idempotencyKey: id,
            payload: {
              id,
              event,
              pipelineId: pipeline.id,
              pipelineSlug: pipeline.slug,
              buildId: build.id,
              buildNumber: build.number,
              state: build.state,
              branch: build.branch ?? null,
              url: build.web_url,
              createdAt: build.created_at,
              startedAt: build.started_at ?? null,
              finishedAt: build.finished_at ?? null,
              blocked: build.blocked ?? false,
              cancelReason: build.cancel_reason ?? null
            }
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => []) // Automatic target subscriptions handle routing.
  .build();

const labels = {
  'build.scheduled': 'Build Scheduled',
  'build.running': 'Build Running',
  'build.finished': 'Build Finished'
};
export const buildTriggers = hookEvents.map(event =>
  SlateTrigger.create(spec, {
    key: event.replace('.', '_'),
    name: labels[event],
    description: `Receive a notification when a Buildkite build is ${event.split('.')[1]}.`
  })
    .triggerGroup(buildEvents)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['pipelineId', 'buildId', 'buildNumber', 'state', 'branch'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.event === event;
    })
    .map(async ctx => ({ type: event, id: ctx.input.id, output: ctx.input }))
    .build()
);
