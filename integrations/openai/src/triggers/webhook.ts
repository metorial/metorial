import { Buffer } from 'node:buffer';
import { skipWebhook, verifyHmacSignature } from '@slates/provider';
import { z } from 'zod';

export const batchEventTypes = [
  'batch.completed',
  'batch.failed',
  'batch.expired',
  'batch.cancelled'
] as const;
export const responseEventTypes = [
  'response.completed',
  'response.failed',
  'response.incomplete',
  'response.cancelled'
] as const;
export const fineTuningEventTypes = [
  'fine_tuning.job.succeeded',
  'fine_tuning.job.failed',
  'fine_tuning.job.cancelled'
] as const;
export const eventTypes = [
  ...batchEventTypes,
  ...responseEventTypes,
  ...fineTuningEventTypes
] as const;
export const endpointId = z
  .string()
  .regex(/^[A-Za-z0-9_-]+$/)
  .max(256);
export const httpsUrl = z
  .url({ protocol: /^https$/ })
  .max(2048)
  .refine(value => {
    if (!URL.canParse(value)) return false;
    const parsed = new URL(value);
    return !parsed.username && !parsed.password && !parsed.hash;
  });
const headerId = z.string().regex(/^[A-Za-z0-9_-]+$/);
const projectScopeSchema = z.object({
  organizationId: headerId.optional(),
  projectId: headerId.optional()
});
export const scopeSchema = projectScopeSchema.extend({
  credentialScope: z.string().regex(/^[A-Za-z0-9_-]{43}$/)
});
export const registrationSchema = projectScopeSchema.extend({
  endpointId,
  url: httpsUrl,
  signingSecret: z
    .string()
    .regex(/^whsec_[A-Za-z0-9+/]+={0,2}$/)
    .max(256)
    .refine(value => {
      const secret = value.slice(6).replace(/=+$/, '');
      const decoded = Buffer.from(secret, 'base64');
      return decoded.length >= 24 && decoded.toString('base64').replace(/=+$/, '') === secret;
    })
});
export const envelope = z.object({
  object: z.literal('event').optional(),
  id: z.string().min(1),
  type: z.string().min(1),
  created_at: z.number().int().nonnegative()
});
export const eventData = z.object({ id: z.string().min(1) });
export const eventSchema = envelope.extend({
  type: z.enum(eventTypes),
  data: eventData
});

export const processOpenAIWebhook = async ({
  request,
  webhookRegistrationPayload
}: {
  request: Request;
  webhookRegistrationPayload: unknown;
}) => {
  const skip = (reason: string, status: number, headers?: Record<string, string>) =>
    skipWebhook(`openai_webhook_${reason}`, { status, headers, body: '' });
  const saved = registrationSchema.safeParse(webhookRegistrationPayload);
  if (!saved.success) return skip('registration_invalid', 500);
  if (request.method !== 'POST') return skip('method_not_allowed', 405, { Allow: 'POST' });

  const deliveryId = request.headers.get('webhook-id');
  const timestamp = request.headers.get('webhook-timestamp');
  const signatures = request.headers.get('webhook-signature')?.split(' ') ?? [];
  if (
    !deliveryId ||
    !/^[!-~]{1,256}$/.test(deliveryId) ||
    deliveryId.includes(',') ||
    !timestamp ||
    !/^[0-9]{1,12}$/.test(timestamp) ||
    signatures.length > 10 ||
    !signatures.some(signature => /^v1,[A-Za-z0-9+/]{43}=$/.test(signature))
  )
    return skip('signature_headers_invalid', 401);
  if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300) {
    return skip('timestamp_out_of_range', 401);
  }

  let raw: Buffer;
  try {
    raw = Buffer.from(await request.arrayBuffer());
  } catch {
    return skip('body_unreadable', 400);
  }
  // OpenAI's delivery ID is not a webhook endpoint ID. The per-endpoint signing
  // secret is the authenticated registration boundary; no project ID is sent.
  const signingInput = Buffer.concat([Buffer.from(`${deliveryId}.${timestamp}.`), raw]);
  const secret = Buffer.from(saved.data.signingSecret.slice(6), 'base64');
  if (
    !signatures.some(
      signature =>
        /^v1,[A-Za-z0-9+/]{43}=$/.test(signature) &&
        verifyHmacSignature({
          secret,
          signature,
          payload: signingInput,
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
    return skip('body_invalid', 400);
  }
  const base = envelope.safeParse(json);
  if (!base.success) return skip('envelope_invalid', 400);
  if (!eventTypes.some(type => type === base.data.type)) return skip('event_unsupported', 200);
  const event = eventSchema.safeParse(json);
  if (!event.success) return skip('event_invalid', 400);

  return {
    events: [{ payload: event.data, matchers: [], idempotencyKey: deliveryId }],
    response: { status: 200, body: '' }
  };
};
