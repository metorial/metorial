import {
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { webhookAccount, webhookSecretSchema } from '../lib/webhook-identity';
import { spec } from '../spec';

let registrationSchema = z.object({
  signingSecret: webhookSecretSchema.describe(
    'Webhook secret generated in the ExpoFP account.'
  ),
  previousSigningSecret: webhookSecretSchema
    .optional()
    .describe('Old signing secret to accept during rotation.')
});
let boothType = z.enum([
  'booth_reserved',
  'booth_assigned',
  'booth_unassigned',
  'booth_on_hold'
]);
let exhibitorType = z.enum(['exhibitor_upserted', 'exhibitor_deleted']);
let boothSchema = z.object({
  Type: boothType,
  ExpoId: z.number().int().positive(),
  ExhibitorId: z.number().int().nonnegative().nullable(),
  BoothId: z.number().int().positive().nullable(),
  BoothKey: z.string().nullable(),
  IsOnHold: z.boolean().nullable()
});
let exhibitorSchema = z.object({
  type: exhibitorType,
  exhibitorId: z.number().int().positive(),
  externalId: z.string().nullable()
});
let deliveryId = z.string().regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
let eventType = z.enum([...boothType.options, ...exhibitorType.options]);
let outputSchema = z.object({
  eventType,
  expoId: z.number().int().positive().optional(),
  exhibitorId: z.number().int().nonnegative().nullable(),
  boothId: z.number().int().positive().nullable().optional(),
  boothKey: z.string().nullable().optional(),
  isOnHold: z.boolean().nullable().optional(),
  externalId: z.string().nullable().optional()
});
let eventSchema = outputSchema.extend({ id: deliveryId });
let matcher = (account: string) => ({ webhookAccount: account });

export let events = triggerGroup(spec, {
  key: 'events',
  name: 'ExpoFP Events',
  description: 'Receive signed booth and exhibitor changes from ExpoFP.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registrationSchema,
      fullConfigSchema: registrationSchema,
      setup: async ctx => ({
        partialWebhookRegistrationPayload: {},
        webhookSetupDocument: [
          '1. In your ExpoFP profile, generate a webhook secret. Keep it private.',
          '2. Enter the secret to finish this setup, and enter the same secret on your ExpoFP connection. During rotation, enter both secrets from the same account here and on the connection before ExpoFP switches over.',
          `3. Only after setup is complete, save and test this webhook URL in ExpoFP: ${ctx.input.webhookUrl}. The URL does not accept requests until setup is complete.`
        ].join('\n')
      }),
      finish: async ctx => ({
        webhookRegistrationPayload: parseWithServiceError(
          registrationSchema,
          {
            ...ctx.input.partialWebhookRegistrationPayload,
            ...ctx.input.userWebhookRegistrationPayload
          },
          'Enter a valid ExpoFP webhook signing secret.'
        )
      })
    },
    process: async ctx => {
      let reject = (status: number, code: string, body: string) => {
        let reason = `expofp_webhook_${code}`;
        if (status >= 400) ctx.warn({ reason, message: body });
        else ctx.info({ reason, message: body });
        return skipWebhook(reason, {
          status,
          body,
          ...(status === 405 && { headers: { Allow: 'POST' } })
        });
      };
      let registration = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!registration.success)
        return reject(500, 'registration_invalid', 'Invalid registration.');
      let { request } = ctx.input;
      if (request.method !== 'POST')
        return reject(405, 'method_not_allowed', 'POST required.');
      let signature = request.headers.get('x-expofp-signature-256');
      if (!signature || !/^sha256=[a-f0-9]{64}$/.test(signature))
        return reject(401, 'signature_invalid', 'Invalid signature.');
      let raw = new Uint8Array(await request.arrayBuffer());
      let verifiedSecret = [
        registration.data.signingSecret,
        registration.data.previousSigningSecret
      ].find(
        secret =>
          secret !== undefined &&
          verifyHmacSignature({
            secret,
            payload: raw,
            signature,
            algorithm: 'sha256',
            digest: 'hex',
            prefix: 'sha256='
          })
      );
      if (!verifiedSecret) return reject(401, 'signature_invalid', 'Invalid signature.');

      // Only the key that verified this request can identify the sender. Another accepted
      // key may belong to a different account. Neither the timestamp nor the UUID is signed.
      let delivery = deliveryId.safeParse(request.headers.get('x-expofp-delivery'));
      if (!delivery.success)
        return reject(400, 'delivery_invalid', 'Missing or invalid delivery ID.');
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return reject(400, 'body_invalid', 'Invalid JSON body.');
      }

      let acknowledgement = { status: 200, body: '' };
      if (Array.isArray(body)) {
        let test = body.length === 1 ? boothSchema.safeParse(body[0]) : null;
        if (
          test?.success &&
          test.data.Type === 'booth_reserved' &&
          test.data.ExhibitorId === 0 &&
          test.data.BoothId === null &&
          test.data.BoothKey === null &&
          test.data.IsOnHold === null
        )
          return { events: [], response: acknowledgement };
        return reject(400, 'payload_invalid', 'Invalid webhook test payload.');
      }
      let envelope = z
        .object({ Type: z.string().optional(), type: z.string().optional() })
        .safeParse(body);
      if (!envelope.success || Boolean(envelope.data.Type) === Boolean(envelope.data.type))
        return reject(400, 'payload_invalid', 'Invalid event envelope.');
      let payload: z.infer<typeof eventSchema>;
      if (boothType.safeParse(envelope.data.Type).success) {
        let result = boothSchema.safeParse(body);
        if (!result.success) return reject(400, 'payload_invalid', 'Invalid booth event.');
        let row = result.data;
        payload = {
          id: delivery.data.toLowerCase(),
          eventType: row.Type,
          expoId: row.ExpoId,
          exhibitorId: row.ExhibitorId,
          boothId: row.BoothId,
          boothKey: row.BoothKey,
          isOnHold: row.IsOnHold
        };
      } else if (exhibitorType.safeParse(envelope.data.type).success) {
        let result = exhibitorSchema.safeParse(body);
        if (!result.success) return reject(400, 'payload_invalid', 'Invalid exhibitor event.');
        let row = result.data;
        payload = {
          id: delivery.data.toLowerCase(),
          eventType: row.type,
          exhibitorId: row.exhibitorId,
          externalId: row.externalId
        };
      } else {
        return reject(200, 'event_unsupported', '');
      }
      return {
        events: [
          {
            idempotencyKey: payload.id,
            payload,
            matchers: [matcher(webhookAccount(verifiedSecret))]
          }
        ],
        response: acknowledgement
      };
    }
  })
  .routingMatchers(async ({ auth }) => {
    let accounts = new Set([auth.webhookAccount, auth.previousWebhookAccount]);
    return [...accounts].flatMap(account => (account ? [matcher(account)] : []));
  })
  .build();

let eventTrigger = (key: z.infer<typeof eventType>, name: string) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(events)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['expoId', 'exhibitorId', 'boothId'])
    .matches(payload => {
      let parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.eventType === key;
    })
    .map(async ({ input: { id, ...output } }) => ({ id, type: key.replace('_', '.'), output }))
    .build();

export let boothReserved = eventTrigger('booth_reserved', 'Booth Reserved');
export let boothAssigned = eventTrigger('booth_assigned', 'Booth Assigned');
export let boothUnassigned = eventTrigger('booth_unassigned', 'Booth Unassigned');
export let boothOnHold = eventTrigger('booth_on_hold', 'Booth Placed on Hold');
export let exhibitorUpserted = eventTrigger(
  'exhibitor_upserted',
  'Exhibitor Created or Updated'
);
export let exhibitorDeleted = eventTrigger('exhibitor_deleted', 'Exhibitor Deleted');
