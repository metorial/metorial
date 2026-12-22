import {
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from '@slates/provider';
import { z } from 'zod';
import { spec } from '../spec';
import {
  appEventSchema,
  buildEventSchema,
  envelopeSchema,
  registrationSchema,
  releaseEventSchema
} from './event-schemas';
import { listTargets, register, unregister } from './registration';

export let appEvents = triggerGroup(spec, {
  key: 'app_events',
  name: 'App Events',
  description: 'Receives build and release events from accessible Heroku apps.',
  eventSchema: appEventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: listTargets,
      webhookRegister: register,
      webhookUnregister: unregister
    },
    process: async ctx => {
      let reject = (
        reason: string,
        status: number,
        message: string,
        headers?: Record<string, string>
      ) => {
        let code = `heroku_webhook_${reason}`;
        ctx.warn({ reason: code, message });
        return skipWebhook(code, { status, body: message, headers });
      };
      let saved = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500, 'Invalid saved webhook.');
      let { request } = ctx.input;
      if (request.method !== 'POST')
        return reject('method_invalid', 405, 'Expected POST.', { Allow: 'POST' });
      let signature = request.headers.get('Heroku-Webhook-Hmac-SHA256');
      let bytes = new Uint8Array(await request.arrayBuffer());
      if (
        !signature ||
        !/^[A-Za-z0-9+/]{43}=$/.test(signature) ||
        !verifyHmacSignature({
          secret: saved.data.secret,
          signature,
          payload: bytes,
          digest: 'base64'
        })
      ) {
        return reject('signature_invalid', 401, 'Invalid webhook signature.');
      }

      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      } catch {
        return reject('json_invalid', 400, 'Invalid JSON body.');
      }
      let envelope = envelopeSchema.safeParse(body);
      if (!envelope.success) return reject('envelope_invalid', 400, 'Invalid event envelope.');
      let { action, resource, webhook_metadata: metadata, id } = envelope.data;
      if (metadata.webhook.id !== saved.data.webhookId)
        return reject('identity_mismatch', 403, 'Webhook ID does not match.');
      if (
        (resource !== 'build' && resource !== 'release') ||
        (action !== 'create' && action !== 'update')
      ) {
        return reject('event_unsupported', 200, 'Event is not subscribed.');
      }
      let event = appEventSchema.safeParse(body);
      if (!event.success)
        return reject('envelope_invalid', 400, 'Invalid build or release payload.');
      if (
        event.data.data.app.id !== saved.data.appId ||
        metadata.event.id !== id ||
        metadata.event.include !== `api:${resource}`
      ) {
        return reject(
          'identity_mismatch',
          403,
          'Event identity does not match the saved webhook.'
        );
      }
      // Heroku signs no attempt timestamp and can send events after a multi-day backlog.
      // Automatic routing uses the verified app subscription, not payload matchers.
      return {
        events: [{ payload: event.data, matchers: [], idempotencyKey: id }],
        response: { status: 204, body: null }
      };
    }
  })
  .routingMatchers(async () => [])
  .build();

let commonOutput = z.object({
  appId: z.string(),
  appName: z.string().nullable(),
  action: z.enum(['create', 'update']),
  status: z.string(),
  eventCreatedAt: z.string(),
  updatedAt: z.string(),
  slugId: z.string().nullable()
});

export let buildChanged = SlateTrigger.create(spec, {
  key: 'build_changed',
  name: 'Build Changed',
  description: 'A new build started or the status of an existing build changed.'
})
  .triggerGroup(appEvents)
  .input(buildEventSchema)
  .output(commonOutput.extend({ buildId: z.string(), releaseId: z.string().nullable() }))
  .eventAttributes(['appId', 'buildId', 'status', 'action'])
  .matches(payload => buildEventSchema.safeParse(payload).success)
  .map(async ({ input: { action, data, created_at, id } }) => ({
    type: `build.${action}`,
    id,
    output: {
      action,
      appId: data.app.id,
      appName: data.app.name ?? null,
      buildId: data.id,
      status: data.status,
      eventCreatedAt: created_at,
      updatedAt: data.updated_at,
      slugId: data.slug?.id ?? null,
      releaseId: data.release?.id ?? null
    }
  }))
  .build();

export let releaseChanged = SlateTrigger.create(spec, {
  key: 'release_changed',
  name: 'Release Changed',
  description: 'A release was created, its status changed, or it became the current release.'
})
  .triggerGroup(appEvents)
  .input(releaseEventSchema)
  .output(
    commonOutput.extend({
      releaseId: z.string(),
      version: z.number(),
      description: z.string().nullable(),
      current: z.boolean().nullable()
    })
  )
  .eventAttributes(['appId', 'releaseId', 'status', 'action'])
  .matches(payload => releaseEventSchema.safeParse(payload).success)
  .map(async ({ input: { action, data, created_at, id } }) => ({
    type: `release.${action}`,
    id,
    output: {
      action,
      appId: data.app.id,
      appName: data.app.name,
      releaseId: data.id,
      status: data.status,
      eventCreatedAt: created_at,
      updatedAt: data.updated_at,
      slugId: data.slug?.id ?? null,
      version: data.version,
      description: data.description ?? null,
      current: data.current ?? null
    }
  }))
  .build();
