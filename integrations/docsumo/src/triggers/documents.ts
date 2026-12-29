import { randomBytes } from 'node:crypto';
import {
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { docsumoServiceError } from '../lib/errors';
import { webhookRecipientId } from '../lib/webhook-recipient';
import { spec } from '../spec';

const idSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const recipientIdSchema = z.string().regex(/^[a-f0-9]{64}$/);
const dateSchema = z.iso.datetime({ offset: true });
const userConfigSchema = z.object({
  userId: idSchema.describe(
    'User ID from Get Account Info for the Docsumo connection this webhook should use.'
  ),
  recipientId: recipientIdSchema.describe(
    'Webhook recipient ID from Get Account Info with Include Webhook Recipient enabled.'
  )
});
const registrationSchema = userConfigSchema.extend({
  secret: z.string().regex(/^[a-f0-9]{64}$/)
});
// https://docsumo.freshdesk.com/support/solutions/articles/88000032883-how-to-export-data-using-webhooks-example-zapier-
const envelopeSchema = z
  .array(z.object({ meta_data: z.object({ status: z.string() }).loose() }))
  .min(1);
const approvedSchema = z.object({
  doc_id: idSchema,
  title: z.string(),
  type: z.string().min(1),
  modified_at_iso: dateSchema,
  status: z.literal('processed'),
  approved_with_error: z.boolean().optional()
});
const outputSchema = z.object({
  documentId: idSchema,
  title: z.string(),
  documentType: z.string().min(1),
  status: z.literal('processed'),
  modifiedAt: dateSchema,
  approvedWithError: z.boolean()
});
const eventSchema = outputSchema.extend({ userId: idSchema, recipientId: recipientIdSchema });
const routingMatcher = (userId: string, recipientId: string) => ({ userId, recipientId });
const eventId = ({ userId, documentId, modifiedAt }: z.infer<typeof eventSchema>) =>
  `docsumo:${userId}:${documentId}:processed:${modifiedAt}`;

export const documentEvents = triggerGroup(spec, {
  key: 'document_events',
  name: 'Document Status Events',
  description: 'Receive notifications when Docsumo processes or approves documents.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema,
      fullConfigSchema: registrationSchema,
      // https://support.docsumo.com/docs/salesforce-integration#step-3-configure-webhooks-in-docsumo
      setup: async ctx => {
        const secret = randomBytes(32).toString('hex');
        return {
          webhookSetupDocument: [
            'With the Docsumo connection for the mode you want to watch, run **Get Account Info** with `includeWebhookRecipient: true`. Enter `userId` as User ID and `webhookRecipientId` as Recipient ID, then complete setup before saving or testing the URL.',
            '',
            'Each registration watches one Docsumo connection key in one mode. Use separate registrations restricted to their respective credentials to watch both modes.',
            '',
            'Once setup is complete, open **Settings > Integrations > Webhook & API** in the matching Docsumo mode and edit its webhook settings. Use the receive URL from the completed registration if it differs from the one below.',
            '',
            `Webhook URL: \`${ctx.input.webhookUrl}\``,
            '',
            `Under **Headers**, add key \`x-custom-auth\` with value \`${secret}\`. Then enable the **Approved** webhook notification.`,
            '',
            'Use a fresh webhook configuration; do not overwrite a URL already used by another integration.'
          ].join('\n'),
          partialWebhookRegistrationPayload: { secret }
        };
      },
      finish: async ctx => ({
        webhookRegistrationPayload: parseWithServiceError(
          registrationSchema,
          {
            userId: ctx.input.userWebhookRegistrationPayload.userId,
            recipientId: ctx.input.userWebhookRegistrationPayload.recipientId,
            secret: ctx.input.partialWebhookRegistrationPayload.secret
          },
          'Invalid Docsumo webhook setup. Enter both IDs from Get Account Info and start setup again if needed.'
        )
      })
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `docsumo_webhook_${reason}`;
        ctx.warn({ message: code });
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registrationSchema.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST')
        return reject('method_not_allowed', 405, { Allow: 'POST' });
      const { userId, recipientId, secret } = saved.data;
      if (!timingSafeStringEqual(secret, request.headers.get('x-custom-auth'))) {
        return reject('secret_invalid', 401);
      }

      let raw: unknown;
      try {
        raw = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return reject('body_invalid', 400);
      }
      // Docsumo documents an array with modified_at_iso and a single object with modified_at:
      // https://docsumo.freshdesk.com/support/solutions/articles/88000032872-webhook-notifications
      const result = envelopeSchema.safeParse(Array.isArray(raw) ? raw : [raw]);
      if (!result.success) return reject('payload_invalid', 400);
      const deliveries = new Map<string, z.infer<typeof eventSchema>>();
      for (const { meta_data } of result.data) {
        if (meta_data.status !== 'processed') continue;
        const approved = approvedSchema.safeParse({
          modified_at_iso: meta_data.modified_at,
          ...meta_data
        });
        if (!approved.success) return reject('payload_invalid', 400);
        const doc = approved.data;
        const payload = {
          userId,
          recipientId,
          documentId: doc.doc_id,
          title: doc.title,
          documentType: doc.type,
          status: doc.status,
          modifiedAt: doc.modified_at_iso,
          approvedWithError: doc.approved_with_error ?? false
        };
        deliveries.set(eventId(payload), payload);
      }
      if (!deliveries.size) return reject('status_unsupported', 200);
      return {
        events: [...deliveries].map(([idempotencyKey, payload]) => ({
          payload,
          idempotencyKey,
          matchers: [routingMatcher(userId, recipientId)]
        })),
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx => {
    const account = await new Client({ token: ctx.auth.token }).getAccountInfo();
    const userId = parseWithServiceError(
      idSchema,
      account.userId,
      'Docsumo did not return a user ID.'
    );
    return [routingMatcher(userId, webhookRecipientId(ctx.auth.token, userId))];
  })
  .build();

export const documentProcessed = SlateTrigger.create(spec, {
  key: 'document_processed',
  name: 'Document Processed or Approved',
  description:
    'Docsumo reports a document as processed or approved, including approval with errors.'
})
  .triggerGroup(documentEvents)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['documentId', 'documentType', 'status', 'approvedWithError'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ auth, input }) => {
    if (webhookRecipientId(auth.token, input.userId) !== input.recipientId) {
      throw docsumoServiceError('The Docsumo webhook does not match the connected API key.');
    }
    const client = new Client({ token: auth.token });
    // The provider does not include an account ID in this delivery. Check the
    // connection still belongs to the saved user and can read this document.
    const { userId } = await client.getAccountInfo();
    if (userId !== input.userId)
      throw docsumoServiceError('The Docsumo webhook does not match the connected user.');
    const doc = await client.getDocumentDetail(input.documentId);
    if (doc.docId !== input.documentId)
      throw docsumoServiceError(
        'The document is not accessible to the connected Docsumo user.'
      );
    const { userId: _userId, recipientId: _recipientId, ...output } = input;
    return { type: 'document.processed', id: eventId(input), output };
  })
  .build();
