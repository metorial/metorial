import { SlateTrigger, skipWebhook, triggerGroup, verifyHmacSignature } from 'slates';
import { spec } from '../spec';
import {
  airtableEventSchema,
  notificationSchema,
  recordChangeOutputSchema,
  recordChangeSchema,
  recordKinds
} from './event-schemas';
import { expandAirtableWebhook } from './expand';
import { airtableAutoRegistration, airtableRegistrationSchema } from './registration';

export const recordEvents = triggerGroup(spec, {
  key: 'record_events',
  name: 'Record events',
  description: 'Records created, updated, or deleted in Airtable bases you can manage.',
  eventSchema: airtableEventSchema
})
  .webhook({
    autoRegistration: airtableAutoRegistration,
    reconcileIntervalSeconds: 3600,
    expandWebhook: expandAirtableWebhook,
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `airtable_webhook_${reason}`;
        ctx.warn({ message: code });
        return skipWebhook(code, { status, headers });
      };
      const saved = airtableRegistrationSchema.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const signature = request.headers.get('x-airtable-content-mac');
      if (!signature) return skip('signature_missing', 401);
      if (!/^hmac-sha256=[a-f0-9]{64}$/.test(signature)) return skip('signature_invalid', 401);
      const raw = new Uint8Array(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: Buffer.from(saved.data.macSecretBase64, 'base64'),
          payload: raw,
          digest: 'hex',
          prefix: 'hmac-sha256=',
          signature
        })
      ) {
        return skip('signature_invalid', 401);
      }
      let payload: unknown;
      try {
        payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('json_invalid', 400);
      }
      const envelope = notificationSchema.safeParse(payload);
      if (!envelope.success) return skip('envelope_invalid', 400);
      const { base, webhook, timestamp } = envelope.data;
      if (base.id !== saved.data.baseId || webhook.id !== saved.data.webhookId) {
        return skip('target_mismatch', 403);
      }
      // Airtable retries notifications for approximately a day. Notifications are
      // only wakeups; the authenticated cursor is the source of event delivery.
      const age = Date.now() - Date.parse(timestamp);
      if (age < -5 * 60 * 1000 || age > 48 * 60 * 60 * 1000) {
        return skip('timestamp_outside_window', 401);
      }
      return {
        events: [
          {
            payload: { kind: 'records_sync', baseId: base.id, webhookId: webhook.id },
            // Automatic delivery is scoped to the saved base and hook.
            matchers: [],
            idempotencyKey: `${webhook.id}:${timestamp}`
          }
        ],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async () => [])
  .build();

const descriptions = {
  record_created: [
    'Record Created',
    'A record is added to an Airtable table.',
    'record.created'
  ],
  record_updated: [
    'Record Updated',
    'A record’s cell values change in an Airtable table.',
    'record.updated'
  ],
  record_deleted: [
    'Record Deleted',
    'A record is removed from an Airtable table.',
    'record.deleted'
  ]
} as const;
export const airtableTriggers = recordKinds.map(kind => {
  const [name, description, type] = descriptions[kind];
  return SlateTrigger.create(spec, { key: kind, name, description })
    .triggerGroup(recordEvents)
    .input(recordChangeSchema)
    .output(recordChangeOutputSchema)
    .eventAttributes(['baseId', 'tableId', 'recordId', 'source'])
    .matches(payload => {
      const record = recordChangeSchema.safeParse(payload);
      return record.success && record.data.kind === kind;
    })
    .map(async ctx => {
      const { kind: _, eventId, ...output } = ctx.input;
      return { type, id: eventId, output };
    })
    .build();
});
