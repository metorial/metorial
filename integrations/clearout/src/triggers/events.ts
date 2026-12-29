import { randomBytes } from 'node:crypto';
import {
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import {
  credentialProof,
  credentialProofPrefix,
  credentialProofSchema,
  routingDigest,
  routingKey,
  webhookMatcher
} from '../lib/webhook-routing';
import { spec } from '../spec';

const routingHeader = 'x-clearout-routing-key';
const signatureHeader = 'x-co-webhook-signature';
const signatureFormat = /^t=(\d{1,12}),\s*v1=([a-f0-9]{64})$/;
const maxAgeSeconds = 300;
const userConfig = z.object({
  signingSecret: z
    .string()
    .trim()
    .min(1)
    .max(1024)
    .describe('Secret Token from Clearout Webhooks.'),
  credentialProof: credentialProofSchema.describe(
    'API token fingerprint printed by the setup command. Do not enter the API token.'
  )
});
const partialConfig = z.object({ routingKeyDigest: routingKey });
const registration = partialConfig.extend(userConfig.shape);
const type = z.enum([
  'email_verifier.instant.completed',
  'email_verifier.bulk.completed',
  'email_finder.instant.completed',
  'email_finder.bulk.completed',
  'form_guard.email_validation.completed',
  'form_guard.phone_validation.completed',
  'form_guard.name_validation.completed'
]);
const datetime = z.iso.datetime({ offset: true });
const mode = z.enum(['live', 'test']);
const status = z.enum(['success', 'error']);
const data = z.looseObject({ list_id: z.string().optional(), name: z.string().optional() });
const envelope = z.object({
  event_id: z.string().min(1).max(256),
  event_type: z.string(),
  event_mode: mode,
  event_created_on: datetime.optional(),
  // The documented instant finder example uses event_on instead.
  event_on: datetime.optional(),
  payload: z.object({ status, data: data.nullish() })
});
const eventSchema = z.object({
  eventId: envelope.shape.event_id,
  eventType: type,
  mode,
  createdAt: datetime,
  status,
  listId: z.string().optional(),
  formName: z.string().optional(),
  data: data.nullable()
});

export const clearoutEvents = triggerGroup(spec, {
  key: 'clearout_events',
  name: 'Clearout Events',
  description: 'Receive Clearout Email Verifier, Email Finder, and Form Guard results.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: userConfig,
      fullConfigSchema: registration,
      async setup({ input }) {
        const key = randomBytes(32).toString('hex');
        const digest = routingDigest(key);
        return {
          partialWebhookRegistrationPayload: { routingKeyDigest: digest },
          webhookSetupDocument: [
            // Shown once: https://docs.clearout.io/developers/webhooks/set-up-and-edit-webhooks
            '1. In Clearout, open **Developers → Webhook** and find the account **Secret Token**. Clearout shows it only when it is generated or rotated: generate it if none exists and copy it, or use your saved copy. Rotating it changes the secret for every webhook in the account.',
            '2. Use the API token of the connection that should receive these events, from the same Clearout account. Run this command locally with Bash and OpenSSL. It prompts for the token without echoing it and prints only its fingerprint:',
            '',
            '   ```sh',
            `   bash -c 'set -o pipefail; read -rsp "Clearout API token: " token || exit 1; printf "\\n" >&2; hash=$(printf "%s%s" "$1" "$token" | openssl dgst -sha256 -r | cut -d " " -f 1) || exit 1; printf "sha256:%s\\n" "$hash"' _ '${credentialProofPrefix(digest)}'`,
            '   ```',
            '',
            '3. Submit the fingerprint and the Clearout **Secret Token** here. Do not paste the API token into this form. Complete setup **before** saving or testing the URL in Clearout.',
            `4. Create or edit a Clearout webhook. Set its URL to \`${input.webhookUrl}\`, select the events you want, and add custom header \`${routingHeader}\` with value \`${key}\`. Save the webhook.`,
            `5. Enter the same value \`${key}\` as the **Webhook routing key** on the Clearout connection. Keep the key private. If the connection's API token changes, repeat webhook setup with the new token and update the custom header and connection routing key.`
          ].join('\n')
        };
      },
      async finish({ input }) {
        const saved = parseWithServiceError(
          partialConfig,
          input.partialWebhookRegistrationPayload,
          'Restart Clearout webhook setup to generate a routing key.'
        );
        const credentials = parseWithServiceError(
          userConfig,
          input.userWebhookRegistrationPayload,
          'Enter the Clearout Secret Token and the API token fingerprint printed by the setup command.'
        );
        return { webhookRegistrationPayload: { ...saved, ...credentials } };
      }
    },
    async process(ctx) {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (
        reason: string,
        responseStatus: number,
        headers?: Record<string, string>
      ) => {
        const code = `clearout_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status: responseStatus, headers });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const signature = signatureFormat.exec(request.headers.get(signatureHeader) ?? '');
      const [, timestamp, hash] = signature ?? [];
      if (!timestamp || !hash) return skip('signature_invalid', 401);
      const age = Math.floor(Date.now() / 1000) - Number(timestamp);
      if (Math.abs(age) > maxAgeSeconds) return skip('timestamp_invalid', 401);
      let raw: Uint8Array;
      try {
        raw = new Uint8Array(await request.arrayBuffer());
      } catch {
        return skip('body_invalid', 400);
      }
      if (
        !verifyHmacSignature({
          secret: saved.data.signingSecret,
          payload: Buffer.concat([Buffer.from(`${timestamp}.`), raw]),
          signature: hash,
          digest: 'hex'
        })
      )
        return skip('signature_invalid', 401);
      const key = routingKey.safeParse(request.headers.get(routingHeader));
      if (
        !key.success ||
        !timingSafeStringEqual(saved.data.routingKeyDigest, routingDigest(key.data))
      )
        return skip('target_mismatch', 403);
      let value: unknown;
      try {
        value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('body_invalid', 400);
      }
      const body = envelope.safeParse(value);
      if (!body.success) return skip('payload_invalid', 400);
      const eventType = type.safeParse(body.data.event_type);
      if (!eventType.success) return skip('event_unsupported', 200);
      const result = body.data.payload.data;
      const event = eventSchema.safeParse({
        eventId: body.data.event_id,
        eventType: eventType.data,
        mode: body.data.event_mode,
        createdAt: body.data.event_created_on ?? body.data.event_on,
        status: body.data.payload.status,
        listId: result?.list_id,
        formName: eventType.data.startsWith('form_guard.') ? result?.name : undefined,
        data: result ?? null
      });
      if (!event.success || (event.data.status === 'success' && !result))
        return skip('payload_invalid', 400);
      return {
        events: [
          {
            payload: event.data,
            matchers: [
              webhookMatcher(saved.data.routingKeyDigest, saved.data.credentialProof)
            ],
            idempotencyKey: event.data.eventId
          }
        ],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async ({ auth }) =>
    auth.webhookRoutingDigest
      ? [
          webhookMatcher(
            auth.webhookRoutingDigest,
            credentialProof(auth.webhookRoutingDigest, auth.token)
          )
        ]
      : []
  )
  .build();

const completed = (eventType: z.infer<typeof type>, key: string, name: string) => {
  const schema = eventSchema.extend({ eventType: z.literal(eventType) });
  return SlateTrigger.create(spec, {
    key,
    name,
    description: 'Receive the Clearout result when this operation finishes.'
  })
    .triggerGroup(clearoutEvents)
    .input(schema)
    .output(schema)
    .eventAttributes(['mode', 'status', 'listId'])
    .matches(value => schema.safeParse(value).success)
    .map(async ({ input }) => ({ type: eventType, id: input.eventId, output: input }))
    .build();
};

export const completionTriggers = [
  completed(
    'email_verifier.instant.completed',
    'instant_verification_completed',
    'Instant Verification Completed'
  ),
  completed(
    'email_verifier.bulk.completed',
    'bulk_verification_completed',
    'Bulk Verification Completed'
  ),
  completed(
    'email_finder.instant.completed',
    'instant_finder_completed',
    'Instant Finder Completed'
  ),
  completed('email_finder.bulk.completed', 'bulk_finder_completed', 'Bulk Finder Completed'),
  completed(
    'form_guard.email_validation.completed',
    'form_guard_email_validation_completed',
    'Form Guard Email Validation Completed'
  ),
  completed(
    'form_guard.phone_validation.completed',
    'form_guard_phone_validation_completed',
    'Form Guard Phone Validation Completed'
  ),
  completed(
    'form_guard.name_validation.completed',
    'form_guard_name_validation_completed',
    'Form Guard Name Validation Completed'
  )
];
