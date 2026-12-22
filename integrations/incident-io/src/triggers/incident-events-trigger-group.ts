import { Buffer } from 'node:buffer';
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

const created = 'public_incident.incident_created_v2';
const updated = 'public_incident.incident_updated_v2';
const statusUpdated = 'public_incident.incident_status_updated_v2';
const kind = z.enum([created, updated, statusUpdated]);
const text = z.string().min(1);
const dashboardUrl = z
  .string()
  .trim()
  .regex(/^https:\/\/app\.incident\.io\/[a-zA-Z0-9_-]+\/?$/)
  .transform(url => url.replace(/\/$/, ''));
const signingSecret = z
  .string()
  .trim()
  .regex(/^whsec_(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}(?:==)?|[A-Za-z0-9+/]{3}=?)?$/)
  .refine(secret => Buffer.from(secret.slice(6), 'base64').length >= 16);
const registration = z.object({
  dashboardUrl: dashboardUrl.describe(
    'Workspace dashboard URL, for example https://app.incident.io/my-org.'
  ),
  signingSecret: signingSecret.describe(
    'Signing secret for this webhook endpoint, starting with whsec_.'
  )
});
const incident = z
  .object({
    id: text,
    name: text,
    permalink: z.string().optional(),
    incident_status: z.object({ id: text, name: text }).passthrough()
  })
  .passthrough();
const status = z.object({ id: text, name: text }).passthrough();
const statusChange = z.object({ incident, previous_status: status, new_status: status });
const envelope = z.object({ event_type: text }).passthrough();
const eventSchema = z.object({
  deliveryId: text,
  eventType: kind,
  incident,
  previousStatus: status.optional(),
  newStatus: status.optional()
});
const output = eventSchema
  .omit({ deliveryId: true, eventType: true })
  .extend({ incidentId: text });
const matcher = (url: string) => ({ dashboardUrl: url });

export const incidentEvents = triggerGroup(spec, {
  key: 'incident_events',
  name: 'Incident Events',
  description: 'Public incident creation, updates, and status changes.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registration,
      fullConfigSchema: registration,
      setup: async ctx => ({
        webhookSetupDocument: [
          '1. In the workspace that issued your API key, open Settings → Webhooks.',
          '2. Create an endpoint, select the three public Incident V2 events (Created, Updated, Status Updated), and copy its signing secret. Do not send a test yet. If the editor requires a URL to reveal the secret, save with a temporary HTTPS URL you control.',
          '3. Enter the workspace dashboard URL and signing secret here to finish setup before saving or testing this receive URL in incident.io:',
          `   \`${ctx.input.webhookUrl}\``,
          '4. Save the final URL and send a test from Settings → Webhooks.'
        ].join('\n'),
        partialWebhookRegistrationPayload: {}
      }),
      finish: async ctx => {
        const result = registration.safeParse(ctx.input.userWebhookRegistrationPayload);
        if (!result.success)
          throw createApiServiceError(
            'Provide the incident.io workspace dashboard URL and webhook signing secret.'
          );
        return { webhookRegistrationPayload: result.data };
      }
    },
    // https://docs.incident.io/api-reference/webhooks#verifying-webhooks
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (reason: string, code: number, headers?: Record<string, string>) => {
        const key = `incident_io_webhook_${reason}`;
        ctx.warn(key);
        return skipWebhook(key, { status: code, headers, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST') return reject('method_invalid', 405, { Allow: 'POST' });
      const id = request.headers.get('webhook-id');
      const timestamp = request.headers.get('webhook-timestamp');
      const signatures = request.headers.get('webhook-signature')?.split(/ +/);
      if (
        !id ||
        !/^[A-Za-z0-9_-]{1,256}$/.test(id) ||
        !timestamp ||
        !/^\d{1,12}$/.test(timestamp) ||
        !signatures?.some(signature => /^v1,[A-Za-z0-9+/]{43}=$/.test(signature))
      )
        return reject('signature_missing_or_malformed', 401);
      if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300)
        return reject('timestamp_out_of_range', 401);
      const body = Buffer.from(await request.arrayBuffer());
      const payload = Buffer.concat([Buffer.from(`${id}.${timestamp}.`), body]);
      const secret = Buffer.from(saved.data.signingSecret.slice(6), 'base64');
      if (
        !signatures.some(
          signature =>
            /^v1,[A-Za-z0-9+/]{43}=$/.test(signature) &&
            verifyHmacSignature({
              secret,
              signature,
              prefix: 'v1,',
              payload,
              digest: 'base64'
            })
        )
      )
        return reject('signature_invalid', 401);

      // The endpoint-specific key authenticates the registration; incident events do not
      // carry a documented workspace ID. Mapping also checks access with the connection key.
      let raw: unknown;
      try {
        raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
      } catch {
        return reject('body_invalid', 400);
      }
      const event = envelope.safeParse(raw);
      if (!event.success) return reject('envelope_invalid', 400);
      const type = kind.safeParse(event.data.event_type);
      if (!type.success) return reject('event_unsupported', 200);
      const resource = event.data[type.data];
      let normalized: z.infer<typeof eventSchema>;
      if (type.data === statusUpdated) {
        const change = statusChange.safeParse(resource);
        if (!change.success) return reject('event_invalid', 400);
        normalized = {
          deliveryId: id,
          eventType: type.data,
          incident: change.data.incident,
          previousStatus: change.data.previous_status,
          newStatus: change.data.new_status
        };
      } else {
        const parsed = incident.safeParse(resource);
        if (!parsed.success) return reject('event_invalid', 400);
        normalized = { deliveryId: id, eventType: type.data, incident: parsed.data };
      }
      return {
        events: [
          {
            payload: normalized,
            matchers: [matcher(saved.data.dashboardUrl)],
            idempotencyKey: id
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx => {
    if (!ctx.auth?.token) return [];
    const identity = await new Client(ctx.auth).getIdentity();
    const url = dashboardUrl.safeParse(identity.identity.dashboard_url);
    if (!url.success)
      throw createApiServiceError('Could not identify the incident.io workspace dashboard.');
    return [matcher(url.data)];
  })
  .build();

export const incidentTriggers = (
  [
    ['incident_created', 'Incident Created', created],
    ['incident_updated', 'Incident Updated', updated],
    ['incident_status_updated', 'Incident Status Updated', statusUpdated]
  ] as const
).map(([key, name, eventType]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(incidentEvents)
    .input(eventSchema)
    .output(output)
    .eventAttributes(['incidentId'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return (
        parsed.success &&
        parsed.data.eventType === eventType &&
        (eventType !== statusUpdated ||
          Boolean(parsed.data.previousStatus && parsed.data.newStatus))
      );
    })
    .map(async ctx => {
      if (!ctx.auth?.token)
        throw createApiServiceError(
          'Connect an incident.io API key with incident read access.'
        );
      const { incident: readable } = await new Client(ctx.auth).getIncident(
        ctx.input.incident.id
      );
      if (readable.id !== ctx.input.incident.id)
        throw createApiServiceError('The incident does not match the delivery.');
      return {
        type: eventType,
        id: ctx.input.deliveryId,
        output: {
          incidentId: ctx.input.incident.id,
          incident: ctx.input.incident,
          previousStatus: ctx.input.previousStatus,
          newStatus: ctx.input.newStatus
        }
      };
    })
    .build()
);
