import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const definitions = [
  ['transcription.created', 'transcription_created', 'Transcription Created'],
  ['transcription.success', 'transcription_completed', 'Transcription Completed'],
  ['transcription.error', 'transcription_failed', 'Transcription Failed'],
  ['live.start_session', 'live_session_started', 'Live Session Started'],
  ['live.start_recording', 'live_recording_started', 'Live Recording Started'],
  ['live.end_recording', 'live_recording_ended', 'Live Recording Ended'],
  ['live.end_session', 'live_session_ended', 'Live Session Ended']
] as const;
const eventName = z.enum(definitions.map(([event]) => event));
const resourceId = z.uuid();
const messageId = z.string().regex(/^msg_[A-Za-z0-9_-]{1,200}$/);
const fingerprint = z.string().regex(/^[a-f0-9]{16}$/);
const signingSecret = z
  .string()
  .regex(/^whsec_[A-Za-z0-9+/_-]{22,128}={0,2}$/)
  .refine(value => Buffer.from(value.slice(6), 'base64').length >= 16);
const registration = z.object({
  keyFingerprint: fingerprint
    .meta({ title: 'API Key Fingerprint' })
    .describe(
      'First 16 hexadecimal characters of the SHA-256 digest of the API key selected for this endpoint.'
    ),
  signingSecret: signingSecret
    .meta({ title: 'Signing Secret' })
    .describe('The whsec_ signing secret from the account webhook endpoint in Gladia Connect.')
});
const output = z.object({
  event: eventName,
  resourceId,
  kind: z.enum(['pre-recorded', 'live'])
});
const payload = output.extend({ messageId, keyFingerprint: fingerprint });
const envelope = z.object({ event: z.string().min(1) });
const knownEnvelope = envelope.extend({ payload: z.object({ id: resourceId }) });
const matcher = (keyFingerprint: string) => ({ keyFingerprint });
const fingerprintFor = (token: string) =>
  createHash('sha256').update(token).digest('hex').slice(0, 16);

export const accountEvents = triggerGroup(spec, {
  key: 'account_events',
  name: 'Account Events',
  description: 'Receive Gladia pre-recorded transcription and live session lifecycle events.',
  eventSchema: payload
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registration,
      fullConfigSchema: registration,
      setup: async ctx => ({
        webhookSetupDocument: [
          '1. If your Gladia plan includes account webhooks, open Gladia Connect → Webhooks as an owner or admin (Gladia Classic accounts use https://app.gladia.io/webhooks). Use the same workspace and region as the connected API key. Create a dedicated endpoint with a temporary HTTPS URL you control. Select the events you want and select only the API key used by this connection.',
          '2. Copy the endpoint signing secret and enter it along with the API key fingerprint. The fingerprint is the first 16 hexadecimal characters of the SHA-256 digest of the API key (see [Gladia’s fingerprint guide](https://eu.docs.gladia.io/introduction/key-addresses/)). Never enter the API key itself here.',
          '3. Finish this setup before saving or testing the final endpoint URL. Edit the existing Gladia endpoint to use the following URL after setup is complete:',
          `   \`${ctx.input.webhookUrl}\``,
          '4. After replacing the API key, run this webhook setup again and update the webhook in the Gladia dashboard.'
        ].join('\n'),
        partialWebhookRegistrationPayload: {}
      }),
      finish: async ctx => {
        const parsed = registration.safeParse({
          ...ctx.input.partialWebhookRegistrationPayload,
          ...ctx.input.userWebhookRegistrationPayload
        });
        if (!parsed.success) {
          throw createApiServiceError(
            'Enter a valid Gladia API key fingerprint and endpoint signing secret.'
          );
        }
        return { webhookRegistrationPayload: parsed.data };
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `gladia_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_not_allowed', 405, { Allow: 'POST' });
      const prefix = request.headers.has('webhook-id') ? 'webhook' : 'svix';
      const id = messageId.safeParse(request.headers.get(`${prefix}-id`));
      const timestamp = request.headers.get(`${prefix}-timestamp`) ?? '';
      const signatures = (request.headers.get(`${prefix}-signature`) ?? '').split(/\s+/);
      if (!id.success || !/^\d{1,12}$/.test(timestamp)) return skip('headers_invalid', 401);
      if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300)
        return skip('timestamp_outside_window', 401);
      let raw: Buffer;
      try {
        raw = Buffer.from(await request.arrayBuffer());
      } catch {
        return skip('body_invalid', 400);
      }
      const signed = Buffer.concat([Buffer.from(`${id.data}.${timestamp}.`), raw]);
      // Gladia does not send an endpoint or key ID. The endpoint-specific secret
      // authenticates the saved registration; mapping also checks resource access.
      if (
        !signatures.some(
          signature =>
            /^v1,[A-Za-z0-9+/]{43}=$/.test(signature) &&
            verifyHmacSignature({
              secret: Buffer.from(saved.data.signingSecret.slice(6), 'base64'),
              payload: signed,
              signature,
              digest: 'base64',
              prefix: 'v1,'
            })
        )
      )
        return skip('signature_invalid', 401);
      let json: unknown;
      try {
        json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('json_invalid', 400);
      }
      const base = envelope.safeParse(json);
      if (!base.success) return skip('envelope_invalid', 400);
      const event = eventName.safeParse(base.data.event);
      if (!event.success) return skip('event_unsupported', 200);
      const body = knownEnvelope.safeParse(json);
      if (!body.success) return skip('envelope_invalid', 400);
      const resource = body.data.payload.id.toLowerCase();
      const response = { status: 200, body: '' };
      if (resource === '00000000-0000-0000-0000-000000000000') return { events: [], response };
      return {
        events: [
          {
            idempotencyKey: id.data,
            matchers: [matcher(saved.data.keyFingerprint)],
            payload: {
              event: event.data,
              resourceId: resource,
              kind: event.data.startsWith('live.') ? 'live' : 'pre-recorded',
              messageId: id.data,
              keyFingerprint: saved.data.keyFingerprint
            }
          }
        ],
        response
      };
    }
  })
  .routingMatchers(async ctx => [matcher(fingerprintFor(ctx.auth.token))])
  .build();

export const accountTriggers = definitions.map(([event, key, name]) =>
  SlateTrigger.create(spec, { key, name, description: `Receive Gladia’s ${event} event.` })
    .triggerGroup(accountEvents)
    .input(payload)
    .output(output)
    .eventAttributes(['resourceId', 'kind'])
    .matches(value => {
      const parsed = payload.safeParse(value);
      return parsed.success && parsed.data.event === event;
    })
    .map(async ctx => {
      const { resourceId, kind, messageId } = ctx.input;
      const client = new Client(ctx.auth);
      const resource =
        kind === 'live'
          ? await client.getLiveSessionResult(resourceId)
          : await client.getTranscription(resourceId);
      if (typeof resource?.id !== 'string' || resource.id.toLowerCase() !== resourceId) {
        throw createApiServiceError(
          'Gladia did not return the resource referenced by this event.'
        );
      }
      return { type: event, id: messageId, output: { event, resourceId, kind } };
    })
    .build()
);
