import { randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

// Credit events are in the webhook guide but not in the API's type list, and one rejected
// type would fail the whole registration.
const families = ['Invoice', 'Quote', 'Customer', 'Contact'];
const types = families.flatMap(family =>
  ['Created', 'Updated', 'Deleted'].map(action => `${family}${action}`)
);
const hookSchema = z.object({ id: z.number().int(), url: z.string().nullish() });
const registrationSchema = z.object({ hookId: z.number().int(), secret: z.string().min(32) });
const deliverySchema = z.object({
  type: z.string(),
  data: z.object({ id: z.union([z.string(), z.number()]) }).catchall(z.unknown())
});
const eventSchema = z.object({
  callId: z.string(),
  eventType: z.string(),
  recordType: z.string(),
  action: z.string(),
  recordId: z.string(),
  record: z.record(z.string(), z.unknown())
});

let targetIdentifier = (token: string) => `altoviz:${seenEntryKey(token)}`;

export let recordEvents = triggerGroup(spec, {
  key: 'record_events',
  name: 'Record Events',
  eventSchema
})
  .routingMatchers(async ctx => [{ account: targetIdentifier(ctx.auth.token) }])
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw createApiServiceError('Unexpected Altoviz page token.');
        return {
          targets: [
            {
              name: 'Altoviz account',
              webhookTargetIdentifier: targetIdentifier(ctx.auth.token),
              webhookTargetPayload: {},
              metadata: {},
              targetOwnership: 'single_user'
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        if (ctx.input.webhookTargetIdentifier !== targetIdentifier(ctx.auth.token))
          throw createApiServiceError('The Altoviz connection changed.');
        let client = new Client(ctx.auth);
        let secret = randomBytes(32).toString('hex');
        let raw = await client.createWebhook({
          name: 'Record events',
          url: ctx.input.webhookUrl,
          secretKey: secret,
          types
        });
        let created = parseWithServiceError(
          hookSchema,
          raw,
          'Altoviz did not return the created webhook.'
        );
        if (created.url !== ctx.input.webhookUrl) {
          await client.deleteWebhook(created.id);
          throw createApiServiceError('Altoviz did not create the requested webhook.');
        }
        return {
          webhookRegistrationIdentifier: String(created.id),
          webhookRegistrationPayload: { hookId: created.id, secret }
        };
      },
      webhookUnregister: async ctx => {
        let saved = parseWithServiceError(
          registrationSchema,
          ctx.input.webhookRegistrationPayload,
          'The saved Altoviz webhook registration is invalid.'
        );
        let client = new Client(ctx.auth);
        let hooks = parseWithServiceError(
          z.array(hookSchema),
          await client.listWebhooks(),
          'Altoviz returned an invalid webhook list.'
        );
        if (hooks.some(hook => hook.id === saved.hookId))
          await client.deleteWebhook(saved.hookId);
      }
    },
    process: async ctx => {
      let request = ctx.input.request;
      if (request.method !== 'POST')
        return skipWebhook('altoviz_webhook_method_not_allowed', { status: 405 });
      let saved = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success)
        return skipWebhook('altoviz_webhook_registration_invalid', { status: 500 });
      let body = await request.text();
      let signature = request.headers.get('x-signature') ?? '';
      // Altoviz does not document the digest encoding.
      let valid = (['hex', 'base64'] as const).some(digest =>
        verifyHmacSignature({
          secret: saved.data.secret,
          payload: body,
          digest,
          signature: digest === 'hex' ? signature.toLowerCase() : signature
        })
      );
      if (!valid) return skipWebhook('altoviz_webhook_signature_invalid', { status: 401 });
      let json: unknown;
      try {
        json = JSON.parse(body);
      } catch {
        return skipWebhook('altoviz_webhook_payload_invalid', { status: 400 });
      }
      let delivery = deliverySchema.safeParse(json);
      if (!delivery.success)
        return skipWebhook('altoviz_webhook_payload_invalid', { status: 400 });
      let { type, data } = delivery.data;
      let match = /^([A-Za-z]+?)(Created|Updated|Deleted)$/.exec(type);
      if (!match?.[1] || !match[2] || !types.includes(type))
        return skipWebhook('altoviz_webhook_event_unsupported', { status: 200 });
      // The delivery `id` identifies the webhook, not the call, so it cannot deduplicate.
      let callId = seenEntryKey(body);
      return {
        events: [
          {
            idempotencyKey: `altoviz:${saved.data.hookId}:${callId}`,
            matchers: [],
            payload: {
              callId,
              eventType: type,
              recordType: match[1].toLowerCase(),
              action: match[2].toLowerCase(),
              recordId: String(data.id),
              record: data
            }
          }
        ]
      };
    }
  })
  .build();

let recordTrigger = (key: string, name: string, description: string, recordTypes: string[]) =>
  SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(recordEvents)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['recordType', 'action', 'recordId'])
    .matches(payload => {
      let parsed = eventSchema.safeParse(payload);
      return parsed.success && recordTypes.includes(parsed.data.recordType);
    })
    .map(async ({ input }) => ({
      type: `${input.recordType}.${input.action}`,
      id: input.callId,
      output: input
    }))
    .build();

export let salesDocumentChanged = recordTrigger(
  'sales_document_changed',
  'Invoice Changed',
  'An invoice is created, updated (including payments), or deleted.',
  ['invoice']
);

export let quoteChanged = recordTrigger(
  'quote_changed',
  'Quote Changed',
  'A quote is created, updated (including acceptance or refusal), or deleted.',
  ['quote']
);

export let customerChanged = recordTrigger(
  'customer_changed',
  'Customer or Contact Changed',
  'A customer or contact is created, updated, or deleted.',
  ['customer', 'contact']
);
