import { SlateTrigger, skipWebhook, triggerGroup, verifyHmacSignature } from 'slates';
import { z } from 'zod';
import { spec } from '../spec';
import { deliverySchema, eventSchema, operations } from './event-schemas';
import { listTargets, register, registration, unregister } from './registration';

const operationSchema = z.enum(operations);
const maxSignatureAgeMs = 5 * 60 * 1000;

export const documentEvents = triggerGroup(spec, {
  key: 'document_events',
  name: 'Document Events',
  description:
    'Receives changes to published Sanity documents across datasets in an authorized project.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: ctx =>
        listTargets(ctx.auth.token, ctx.input.pageToken, reason => ctx.warn(reason)),
      webhookRegister: ctx => register(ctx.auth.token, ctx.input, reason => ctx.warn(reason)),
      webhookUnregister: ctx =>
        unregister(ctx.auth.token, ctx.input.webhookRegistrationPayload)
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `sanity_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const header = request.headers.get('sanity-webhook-signature');
      const signature = header?.match(/^t=(\d{13}),v1=([A-Za-z0-9_-]{43})$/);
      if (!signature) return skip('signature_invalid', 401);
      const [, timestamp, digest] = signature;
      if (Math.abs(Date.now() - Number(timestamp)) > maxSignatureAgeMs)
        return skip('signature_stale', 401);
      let raw: Buffer;
      try {
        raw = Buffer.from(await request.arrayBuffer());
      } catch {
        return skip('body_invalid', 400);
      }
      const signatureBytes = Buffer.from(digest!, 'base64url');
      if (
        signatureBytes.toString('base64url') !== digest ||
        !verifyHmacSignature({
          secret: saved.data.secret,
          payload: Buffer.concat([Buffer.from(`${timestamp}.`), raw]),
          digest: 'base64',
          signature: signatureBytes.toString('base64')
        })
      )
        return skip('signature_invalid', 401);
      if (
        request.headers.get('sanity-webhook-id') !== saved.data.hookId ||
        request.headers.get('sanity-project-id') !== saved.data.projectId
      )
        return skip('target_mismatch', 403);
      let json: unknown;
      try {
        json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('json_invalid', 400);
      }
      const delivery = deliverySchema.safeParse(json);
      if (!delivery.success) return skip('envelope_invalid', 400);
      const { projectId, dataset, operation, before, after } = delivery.data;
      if (
        projectId !== saved.data.projectId ||
        request.headers.get('sanity-dataset') !== dataset
      )
        return skip('target_mismatch', 403);
      if (!operationSchema.safeParse(operation).success) return skip('event_unsupported', 200);
      const document = after ?? before;
      if (
        !document ||
        (operation === 'create' && (before || !after)) ||
        (operation === 'update' && (!before || !after || before._id !== after._id)) ||
        (operation === 'delete' && (!before || after)) ||
        request.headers.get('sanity-operation') !== operation ||
        request.headers.get('sanity-document-id') !== document._id
      )
        return skip('event_mismatch', 400);
      const payload = eventSchema.safeParse({
        ...delivery.data,
        id: request.headers.get('idempotency-key'),
        documentId: document._id,
        documentType: document._type
      });
      if (!payload.success) return skip('event_invalid', 400);
      return {
        // Automatic subscriptions route this registration directly.
        events: [{ payload: payload.data, idempotencyKey: payload.data.id, matchers: [] }],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => []) // Automatic subscriptions route by target.
  .build();

export const documentTriggers = (
  [
    {
      operation: 'create',
      key: 'document_created',
      name: 'Document Created',
      type: 'document.created'
    },
    {
      operation: 'update',
      key: 'document_updated',
      name: 'Document Updated',
      type: 'document.updated'
    },
    {
      operation: 'delete',
      key: 'document_deleted',
      name: 'Document Deleted',
      type: 'document.deleted'
    }
  ] as const
).map(family => {
  const schema = eventSchema.extend({ operation: z.literal(family.operation) });
  return SlateTrigger.create(spec, { key: family.key, name: family.name })
    .triggerGroup(documentEvents)
    .input(schema)
    .output(schema)
    .eventAttributes(['projectId', 'dataset', 'documentId', 'documentType'])
    .matches(payload => schema.safeParse(payload).success)
    .map(async ctx => ({ type: family.type, id: ctx.input.id, output: ctx.input }))
    .build();
});
