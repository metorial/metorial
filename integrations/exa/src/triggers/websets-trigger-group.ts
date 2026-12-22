import {
  type SlateWebhookProcessHandler,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { ExaClient } from '../lib/client';
import { spec } from '../spec';
import { eventSchema, subscribedEvents } from './event-schemas';
import { listTargets, register, registrationSchema, unregister } from './registration';

const signatureFormat = /^t=(\d{1,15})(?:,\s*v1=[a-f0-9]{64})+$/;

const process: SlateWebhookProcessHandler = async ctx => {
  const reject = (reason: string, status: number, headers?: Record<string, string>) => {
    const code = `exa_webhook_${reason}`;
    ctx.warn(code);
    return skipWebhook(code, { status, headers, body: '' });
  };
  const saved = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
  if (!saved.success) return reject('registration_invalid', 500);
  const { request } = ctx.input;
  if (request.method !== 'POST') return reject('method_invalid', 405, { Allow: 'POST' });
  const header = request.headers.get('exa-signature');
  if (!header) return reject('signature_missing', 401);
  const timestamp = signatureFormat.exec(header)?.[1];
  if (!timestamp) return reject('signature_malformed', 401);
  if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300)
    return reject('signature_stale', 401);

  let bytes: ArrayBuffer;
  try {
    bytes = await request.arrayBuffer();
  } catch {
    return reject('body_unreadable', 400);
  }
  const signed = Buffer.concat([Buffer.from(`${timestamp}.`), Buffer.from(bytes)]);
  const valid = header
    .split(',')
    .slice(1)
    .some(part =>
      verifyHmacSignature({
        secret: saved.data.signingSecret,
        signature: part.trim().slice(3),
        payload: signed,
        digest: 'hex'
      })
    );
  if (!valid) return reject('signature_invalid', 401);
  // Exa's Event object has no hook or team ID. The per-endpoint signing secret
  // authenticates the saved registration; the format distinguishes the two
  // independently documented Exa webhook APIs.
  if (request.headers.get('exa-webhook-format') !== 'websets-event.v1')
    return reject('format_invalid', 400);

  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return reject('json_invalid', 400);
  }
  const event = eventSchema.safeParse(json);
  if (!event.success) return reject('envelope_invalid', 400);
  if (!subscribedEvents.includes(event.data.type)) return reject('event_unsupported', 200);
  return {
    // Automatic registrations route to subscribed connections.
    events: [{ payload: event.data, matchers: [], idempotencyKey: event.data.id }],
    response: { status: 200, body: '' }
  };
};

export const websetsEvents = triggerGroup(spec, {
  key: 'websets_events',
  name: 'Websets Events',
  description:
    'Receive Websets events from the Exa team associated with the connected API key.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: ctx =>
        listTargets(new ExaClient(ctx.auth.token), ctx.input.pageToken),
      webhookRegister: ctx => register(new ExaClient(ctx.auth.token), ctx.input),
      webhookUnregister: ctx =>
        unregister(new ExaClient(ctx.auth.token), ctx.input.webhookRegistrationPayload)
    },
    process
  })
  .routingMatchers(async () => []) // Automatic target subscriptions determine routing.
  .build();
