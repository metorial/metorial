import { createHash } from 'node:crypto';
import { parseWithServiceError, skipWebhook, triggerGroup, verifyHmacSignature } from 'slates';
import { z } from 'zod';
import { spec } from '../spec';
import { contractEvent, contractStatuses, envelope, eventKey } from './event-schemas';

const setupSchema = z.object({
  signingSecret: z.string().trim().min(1).meta({
    title: 'Secret Token',
    description: 'The eSignatures.io Secret Token shown on the API dashboard.'
  })
});

// Each account signs with its own API token. Never expose it in the routing matcher.
const matcher = (secret: string) => ({
  account: createHash('sha256').update('esignatures-io:webhook:').update(secret).digest('hex')
});

export const contracts = triggerGroup(spec, {
  key: 'contracts',
  name: 'Contract Events',
  eventSchema: contractEvent
})
  .webhook({
    manualRegistration: {
      userConfigSchema: setupSchema,
      fullConfigSchema: setupSchema,
      setup: async ({ input }) => ({
        webhookSetupDocument: [
          '1. In eSignatures.io, open Automation / API / AI → API and find your Secret Token.',
          '2. Enter the token here and finish setup before saving or testing the URL. The endpoint rejects requests until setup is complete.',
          `3. In the eSignatures.io API panel, set the Webhook URL to \`${input.webhookUrl}\`.`,
          '4. Connect using the same account and Secret Token. After replacing the Secret Token, update the connection and run this webhook setup again.'
        ].join('\n'),
        partialWebhookRegistrationPayload: {}
      }),
      finish: async ({ input }) => ({
        webhookRegistrationPayload: parseWithServiceError(
          setupSchema,
          {
            ...input.partialWebhookRegistrationPayload,
            ...input.userWebhookRegistrationPayload
          },
          'Enter the Secret Token from the eSignatures.io API dashboard.'
        )
      })
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `esignatures_io_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers });
      };
      const saved = setupSchema.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST') return reject('method_invalid', 405, { Allow: 'POST' });
      const signature = request.headers.get('x-signature-sha256');
      if (!signature || !/^[a-f0-9]{64}$/i.test(signature))
        return reject('signature_invalid', 401);

      let raw: Uint8Array;
      try {
        raw = new Uint8Array(await request.arrayBuffer());
      } catch {
        return reject('body_invalid', 400);
      }
      // The per-account signature is the identity check. There is no account ID,
      // delivery ID or timestamp in the documented envelope.
      if (
        !verifyHmacSignature({
          secret: saved.data.signingSecret,
          payload: raw,
          digest: 'hex',
          signature: signature.toLowerCase()
        })
      )
        return reject('signature_invalid', 401);

      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return reject('body_invalid', 400);
      }
      const header = envelope.safeParse(body);
      if (!header.success) return reject('envelope_invalid', 400);
      if (!contractStatuses.some(status => status === header.data.status)) {
        ctx.info('esignatures_io_webhook_event_unsupported');
        return skipWebhook('esignatures_io_webhook_event_unsupported', { status: 200 });
      }
      const event = contractEvent.safeParse(body);
      if (!event.success) return reject('envelope_invalid', 400);
      return {
        response: { status: 200 },
        events: [
          {
            payload: event.data,
            matchers: [matcher(saved.data.signingSecret)],
            idempotencyKey: eventKey(event.data)
          }
        ]
      };
    }
  })
  .routingMatchers(async ctx => [matcher(ctx.auth.token.trim())])
  .build();
