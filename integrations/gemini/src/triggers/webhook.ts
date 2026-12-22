import { Buffer } from 'node:buffer';
import { skipWebhook, verifyHmacSignature } from '@slates/provider';
import { z } from 'zod';

export const batchEventTypes = ['batch.succeeded', 'batch.failed', 'batch.expired'] as const;
export const eventTypes = [...batchEventTypes, 'video.generated'] as const;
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
export const scopeSchema = z.object({
  apiVersion: z.enum(['v1', 'v1beta']),
  credentialScope: z.string().regex(/^[A-Za-z0-9_-]{43}$/)
});
export const registrationSchema = scopeSchema.extend({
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
const deliveryIdSchema = z
  .string()
  .regex(/^[!-~]{1,256}$/)
  .refine(value => !value.includes(','));
export const envelope = z.object({
  type: z.string().min(1),
  version: z.literal('v1'),
  timestamp: z.iso.datetime({ offset: true })
});
export const eventData = z.object({
  id: z.string().min(1),
  output_file_uri: z.string().optional(),
  file_name: z.string().optional(),
  error_code: z.union([z.string(), z.number().int()]).optional(),
  error_message: z.string().optional()
});
export const eventSchema = envelope.extend({
  type: z.enum(eventTypes),
  data: eventData,
  deliveryId: deliveryIdSchema
});

export const processGeminiWebhook = async ({
  request,
  webhookRegistrationPayload
}: {
  request: Request;
  webhookRegistrationPayload: unknown;
}) => {
  const skip = (reason: string, status: number, headers?: Record<string, string>) =>
    skipWebhook(`gemini_webhook_${reason}`, { status, headers, body: '' });
  const saved = registrationSchema.safeParse(webhookRegistrationPayload);
  if (!saved.success) return skip('registration_invalid', 500);
  if (request.method !== 'POST') return skip('method_not_allowed', 405, { Allow: 'POST' });

  const deliveryId = deliveryIdSchema.safeParse(request.headers.get('webhook-id'));
  const timestamp = request.headers.get('webhook-timestamp');
  const signatures = request.headers.get('webhook-signature')?.split(' ') ?? [];
  if (
    !deliveryId.success ||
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
  // Only a static endpoint's own secret authenticates delivery. The signed
  // webhook-id is a delivery ID, not the webhook resource ID.
  const signingInput = Buffer.concat([Buffer.from(`${deliveryId.data}.${timestamp}.`), raw]);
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
  const event = eventSchema.safeParse({
    ...base.data,
    data: (json as { data?: unknown }).data,
    deliveryId: deliveryId.data
  });
  if (!event.success) return skip('event_invalid', 400);

  return {
    events: [{ payload: event.data, matchers: [], idempotencyKey: deliveryId.data }],
    response: { status: 200, body: '' }
  };
};
