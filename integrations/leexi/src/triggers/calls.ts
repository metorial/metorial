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

const apiKeyId = z
  .string()
  .regex(/^[^\s:]{1,256}$/)
  .describe('The ID, not the secret, of the Leexi API key used by the receiving connection.');
const signingSecret = z
  .string()
  .regex(/^whsec_[A-Za-z0-9+/]{20,128}={0,2}$/)
  .refine(value => {
    const encoded = value.slice(6);
    const decoded = Buffer.from(encoded, 'base64');
    return decoded.length >= 16 && decoded.toString('base64') === encoded;
  })
  .describe('The whsec_ signing secret from the Leexi webhook edit window.');
const registration = z.object({ apiKeyId, signingSecret });
const matcher = (keyId: string) => ({ apiKeyId: keyId });
const deliveryId = z.string().regex(/^[A-Za-z0-9_-]{1,256}$/);
const envelope = z.object({ event: z.string().min(1) });
const incoming = envelope.extend({
  event: z.literal('call.processed'),
  data: z.object({ uuid: z.uuid() })
});
const eventSchema = z.object({
  event: z.literal('call.processed'),
  callUuid: z.uuid(),
  deliveryId
});
const callDetails = z.object({
  uuid: z.uuid(),
  title: z.string().nullish(),
  summary: z.string().nullish(),
  simple_transcript: z.string().nullish(),
  performed_at: z.string().nullish(),
  leexi_url: z.string().nullish()
});
const outputSchema = z.object({
  callUuid: z.uuid(),
  title: z.string().nullable(),
  summary: z.string().nullable(),
  simpleTranscript: z.string().nullable(),
  performedAt: z.string().nullable(),
  leexiUrl: z.string().nullable()
});

export const callEvents = triggerGroup(spec, {
  key: 'call_events',
  name: 'Call Events',
  description:
    'Receive signed notifications when Leexi finishes processing a call or meeting.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registration,
      fullConfigSchema: registration,
      async setup({ input }) {
        return {
          webhookSetupDocument: [
            'You need the Leexi AI Meeting plan, permission to edit webhooks, and a connected API key with `read_calls`.',
            `In Leexi, go to **Settings → Advanced → Webhooks** and add a webhook for \`${input.webhookUrl}\`. Restrict it to calls the connected key should receive.`,
            'Leexi sends a test on creation before it shows the signing secret. The URL rejects requests until setup is complete, so Leexi may leave the saved webhook inactive.',
            'Open the webhook’s edit window and copy its signing secret. Enter it and the API Key ID of the receiving connection here. Finish this setup before testing again or activating the webhook in Leexi.',
            'To stop delivery, disable the webhook in Leexi. If you regenerate its signing secret, update this setup before reactivating it.',
            'After replacing the API key, run this webhook setup again with the new API Key ID.'
          ].join('\n\n'),
          partialWebhookRegistrationPayload: {}
        };
      },
      async finish({ input }) {
        const saved = registration.safeParse(input.userWebhookRegistrationPayload);
        if (!saved.success) {
          throw createApiServiceError(
            'Enter the Leexi API Key ID and a valid whsec_ webhook signing secret.'
          );
        }
        return { webhookRegistrationPayload: saved.data };
      }
    },
    async process(ctx) {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn(`leexi_webhook_${reason}`);
        return skipWebhook(`leexi_webhook_${reason}`, { status, headers });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const id = deliveryId.safeParse(request.headers.get('webhook-id'));
      const timestamp = request.headers.get('webhook-timestamp');
      const signatures = (request.headers.get('webhook-signature') ?? '')
        .split(/\s+/)
        .filter(value => /^v1,[A-Za-z0-9+/]{43}=$/.test(value));
      if (
        !id.success ||
        !timestamp ||
        !/^[1-9]\d{0,14}$/.test(timestamp) ||
        !signatures.length
      ) {
        return skip('signature_invalid', 401);
      }
      if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300) {
        return skip('timestamp_outside_window', 401);
      }
      let raw: Buffer;
      try {
        raw = Buffer.from(await request.arrayBuffer());
      } catch {
        return skip('body_invalid', 400);
      }
      const payload = Buffer.concat([Buffer.from(`${id.data}.${timestamp}.`), raw]);
      const secret = Buffer.from(saved.data.signingSecret.slice(6), 'base64');
      if (
        !signatures.some(signature =>
          verifyHmacSignature({ secret, payload, signature, digest: 'base64', prefix: 'v1,' })
        )
      ) {
        return skip('signature_invalid', 401);
      }
      let json: unknown;
      try {
        json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('body_invalid', 400);
      }
      const header = envelope.safeParse(json);
      if (!header.success) return skip('payload_invalid', 400);
      if (header.data.event !== 'call.processed') return skip('event_unsupported', 200);
      const parsed = incoming.safeParse(json);
      if (!parsed.success) return skip('payload_invalid', 400);

      // The per-webhook signing secret is the endpoint identity. Leexi sends
      // neither an account nor a webhook ID; webhook-id identifies the delivery.
      // Only carry the call ID forward; access to its contents is checked in map.
      return {
        events: [
          {
            payload: {
              event: parsed.data.event,
              callUuid: parsed.data.data.uuid,
              deliveryId: id.data
            },
            matchers: [matcher(saved.data.apiKeyId)],
            idempotencyKey: id.data
          }
        ],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async ({ auth }) => {
    const decoded = Buffer.from(auth.token, 'base64').toString('utf8');
    const separator = decoded.indexOf(':');
    if (separator <= 0 || separator === decoded.length - 1) return [];
    const keyId = apiKeyId.safeParse(decoded.slice(0, separator));
    return keyId.success ? [matcher(keyId.data)] : [];
  })
  .build();

export const callProcessed = SlateTrigger.create(spec, {
  key: 'call_processed',
  name: 'Call Processed'
})
  .triggerGroup(callEvents)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['callUuid'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ({ auth, input }) => {
    const result: unknown = await new Client(auth.token).getCall(input.callUuid, 'event');
    const wrapped = z.object({ data: callDetails }).safeParse(result);
    const direct = callDetails.safeParse(result);
    const call = wrapped.success ? wrapped.data.data : direct.success ? direct.data : null;
    if (!call || call.uuid.toLowerCase() !== input.callUuid.toLowerCase()) {
      throw createApiServiceError(
        'Leexi did not return the processed call for this connection.'
      );
    }
    return {
      type: input.event,
      id: input.deliveryId,
      output: {
        callUuid: input.callUuid,
        title: call.title ?? null,
        summary: call.summary ?? null,
        simpleTranscript: call.simple_transcript ?? null,
        performedAt: call.performed_at ?? null,
        leexiUrl: call.leexi_url ?? null
      }
    };
  })
  .build();
