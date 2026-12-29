import { skipWebhook, verifyHmacSignature } from 'slates';
import { deliverySchema, eventId, hookIdSchema, registrationSchema } from './event-schemas';

const MAX_SKEW_SECONDS = 300;

export const processServiceHook = async (ctx: {
  input: { request: Request; webhookRegistrationPayload: unknown };
  warn: (entry: object) => void;
}) => {
  const reject = (
    status: number,
    reason: string,
    body: string,
    headers?: Record<string, string>
  ) => {
    ctx.warn({ reason, status, message: body });
    return skipWebhook(reason, { status, body, headers });
  };
  const { request } = ctx.input;
  const registration = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
  if (!registration.success) {
    return reject(
      500,
      'sentry_webhook_registration_invalid',
      'Invalid service hook registration.'
    );
  }
  if (request.method !== 'POST') {
    return reject(405, 'sentry_webhook_method_not_allowed', 'POST required.', {
      Allow: 'POST'
    });
  }
  const raw = new Uint8Array(await request.arrayBuffer());
  const signature = request.headers.get('x-servicehook-signature');
  if (!signature || !/^[a-f0-9]{64}$/.test(signature)) {
    return reject(401, 'sentry_webhook_signature_invalid', 'Invalid service hook signature.');
  }
  // Sentry's service hook signs the raw body only. The unsigned timestamp is a
  // freshness check, not an authenticated nonce. Event IDs dedupe deliveries.
  const timestamp = request.headers.get('x-servicehook-timestamp');
  if (
    !timestamp ||
    !/^[0-9]{1,12}$/.test(timestamp) ||
    Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > MAX_SKEW_SECONDS
  ) {
    return reject(
      401,
      'sentry_webhook_timestamp_invalid',
      'Invalid or stale service hook timestamp.'
    );
  }
  if (
    !verifyHmacSignature({
      secret: registration.data.signingSecret,
      payload: raw,
      signature,
      digest: 'hex'
    })
  ) {
    return reject(401, 'sentry_webhook_signature_invalid', 'Invalid service hook signature.');
  }
  const hookId = hookIdSchema.safeParse(request.headers.get('x-servicehook-guid'));
  if (!hookId.success || hookId.data !== registration.data.hookId) {
    return reject(403, 'sentry_webhook_hook_mismatch', 'Service hook identity mismatch.');
  }
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
  } catch {
    return reject(400, 'sentry_webhook_json_invalid', 'Invalid service hook JSON.');
  }
  const delivery = deliverySchema.safeParse(value);
  if (!delivery.success) {
    return reject(400, 'sentry_webhook_payload_invalid', 'Invalid service hook event.');
  }
  const { project, group, event } = delivery.data;
  const { region, organizationId, projectId } = registration.data;
  if (
    event.projectID !== projectId ||
    group.project.id !== projectId ||
    event.groupID !== group.id
  ) {
    return reject(
      403,
      'sentry_webhook_target_mismatch',
      'Service hook project or issue identity mismatch.'
    );
  }
  const dateCreated =
    event.dateCreated ??
    (event.endTimestamp == null
      ? undefined
      : new Date(event.endTimestamp * 1000).toISOString());
  if (!dateCreated) {
    return reject(400, 'sentry_webhook_payload_invalid', 'Invalid service hook event.');
  }
  const payload = {
    type: 'event.created' as const,
    region,
    organizationId,
    projectId,
    projectSlug: project.slug,
    projectName: project.name,
    issueId: group.id,
    shortId: group.shortId ?? undefined,
    issueTitle: group.title,
    issueUrl: group.url,
    eventId: event.eventID,
    eventUrl: event.url,
    dateCreated,
    platform: event.platform
  };
  return {
    // Automatic project subscriptions control routing; these matchers are unused.
    events: [{ payload, idempotencyKey: eventId(payload), matchers: [] }],
    response: { status: 200, body: '' }
  };
};
