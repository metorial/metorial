import { createHash, randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import {
  pairingTokenSchema,
  webhookBinding,
  webhookBindingSchema,
  webhookMatchers
} from '../lib/webhook-binding';
import { spec } from '../spec';

const families = {
  'doc.received': ['document_received', 'Document Received'],
  'doc.parsed': ['document_parsed', 'Document Parsed'],
  'doc.parsed.flat': ['document_parsed_flat', 'Document Parsed (Flat)'],
  'doc.fail': ['document_failed', 'Document Parsing Failed'],
  'table.parsed': ['table_parsed', 'Table Parsed']
} as const;
const kind = z.enum(Object.keys(families) as (keyof typeof families)[]);
const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const hook = z
  .object({
    mailboxId: id.meta({
      title: 'Mailbox ID',
      description: 'ID of the Parsio mailbox that owns the webhook.'
    }),
    event: kind.meta({
      title: 'Event',
      description: 'The exact event selected for this webhook in Parsio.'
    }),
    tableId: id
      .optional()
      .meta({ title: 'Table ID', description: 'Required only for table.parsed.' }),
    signingSecret: z.string().trim().min(1).max(1024).meta({
      title: 'Signing secret',
      description: 'Copy the Signing Secret shown for this webhook in Parsio.'
    })
  })
  .refine(value => (value.event === 'table.parsed') === (value.tableId !== undefined), {
    path: ['tableId'],
    message: 'A table ID is required for table.parsed and must be omitted for document events.'
  });
const targetId = (value: z.infer<typeof hook>) =>
  JSON.stringify([value.mailboxId, value.event, value.tableId ?? null]);
const hooks = z
  .array(hook)
  .min(1)
  .max(25)
  .refine(rows => new Set(rows.map(row => row.signingSecret)).size === rows.length, {
    message: 'Each Parsio webhook must have a distinct signing secret.'
  })
  .refine(rows => new Set(rows.map(targetId)).size === rows.length, {
    message: 'Configure at most one webhook per mailbox, event and table.'
  })
  .meta({
    title: 'Parsio webhooks',
    description: 'Enter the settings and signing secret for each webhook you created.'
  });
const userConfigSchema = z.object({ pairingToken: pairingTokenSchema, hooks });
const registration = z.object({ binding: webhookBindingSchema, hooks });
const record = z.record(z.string(), z.unknown());
const data = z.union([record, z.array(record)]);
const envelope = z.looseObject({ doc_id: id });
const documentFields = z.object({
  name: z.string().nullish(),
  filename: z.string().nullish(),
  status: z.string().nullish(),
  created_at: z.string().nullish(),
  processed_at: z.string().nullish()
});
const outputSchema = z.object({
  documentId: id.optional(),
  mailboxId: id,
  tableId: id.optional(),
  name: z.string().optional(),
  status: z.string().optional(),
  createdAt: z.string().optional(),
  processedAt: z.string().optional(),
  data
});
const eventSchema = outputSchema.extend({ event: kind, deliveryId: z.string().length(64) });

// https://help.parsio.io/data-export-integrations/send-data-to-webhook-1
// https://help.parsio.io/public-api/parsio-public-api#manage-webhooks
export const mailboxEvents = triggerGroup(spec, {
  key: 'mailbox_events',
  name: 'Mailbox Events',
  description:
    'Watch mailboxes for document receipt, parsing, failures, and parsed table data.',
  eventSchema
})
  .routingMatchers(async ctx => webhookMatchers(ctx.auth.webhookBinding))
  .webhook({
    manualRegistration: {
      userConfigSchema,
      fullConfigSchema: registration,
      setup: async ctx => {
        const address = ctx.input.webhookUrl;
        const url = URL.canParse(address) ? new URL(address) : null;
        if (!url || url.protocol !== 'https:' || url.username || url.password || url.hash) {
          throw createApiServiceError(
            'Use an HTTPS callback URL without credentials or fragments.'
          );
        }
        return {
          partialWebhookRegistrationPayload: {},
          webhookSetupDocument: [
            '1. Generate a private pairing token with `openssl rand -hex 32`. Add it to the intended Parsio API-key connection. Do not send it to Parsio.',
            '2. In the intended Parsio mailbox, go to **Integrations → Webhooks → Create a webhook** and choose one event. Use `https://callback-setup.invalid/parsio` as the temporary URL and leave the hook disabled if possible.',
            '3. Copy the webhook’s **Signing Secret** shown by Parsio. Enter it here with the mailbox ID, selected event, and table ID for `table.parsed`. Repeat for each webhook, then save the pairing token and the webhooks together.',
            '4. The callback URL rejects requests until setup is complete. After saving the configuration, update the URL in Parsio and enable delivery. If needed, use the Update a webhook endpoint in the [Parsio API reference](https://help.parsio.io/public-api/parsio-public-api#manage-webhooks).',
            `   Callback URL: \`${address}\``,
            '5. To stop delivery, disable or delete the webhooks in Parsio.'
          ].join('\n')
        };
      },
      finish: async ctx => {
        const config = parseWithServiceError(
          userConfigSchema,
          ctx.input.userWebhookRegistrationPayload,
          'Provide the pairing token and a distinct Signing Secret for each Parsio webhook.'
        );
        if (config.hooks.some(entry => entry.signingSecret === config.pairingToken)) {
          throw createApiServiceError(
            'Use the Signing Secret shown by Parsio, not the pairing token.'
          );
        }
        return {
          webhookRegistrationPayload: {
            binding: webhookBinding(config.pairingToken),
            hooks: config.hooks
          }
        };
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `parsio_io_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const signature = request.headers.get('parsio-signature');
      if (!signature || !/^[A-Za-z0-9+/]{43}=$/.test(signature))
        return skip('signature_invalid', 403);
      let raw: Uint8Array;
      try {
        raw = new Uint8Array(await request.arrayBuffer());
      } catch {
        return skip('body_invalid', 400);
      }
      const matched = saved.data.hooks.find(({ signingSecret }) =>
        verifyHmacSignature({
          secret: signingSecret,
          payload: raw,
          signature,
          digest: 'base64'
        })
      );
      if (!matched) return skip('signature_invalid', 403);
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('json_invalid', 400);
      }
      const { mailboxId, event, tableId } = matched;
      const document = envelope.safeParse(body);
      const delivery = event === 'table.parsed' ? data.safeParse(body) : document;
      if (!delivery.success) return skip('envelope_invalid', 400);
      // The per-hook secret identifies the configured source. Parsed data may
      // contain custom fields named event, mailbox_id, or payload.
      const fields = documentFields.safeParse(document.data);
      const documentId = document.data?.doc_id;
      // Table-only deliveries can be identical across different documents.
      // Without a provider identity, allow retries rather than drop new rows.
      const idempotencyKey = documentId
        ? createHash('sha256').update(targetId(matched)).update(raw).digest('hex')
        : undefined;
      return {
        events: [
          {
            payload: {
              event,
              deliveryId: idempotencyKey ?? randomBytes(32).toString('hex'),
              documentId,
              mailboxId,
              tableId,
              name: fields.data?.name ?? fields.data?.filename ?? undefined,
              status: fields.data?.status ?? undefined,
              createdAt: fields.data?.created_at ?? undefined,
              processedAt: fields.data?.processed_at ?? undefined,
              data: delivery.data
            },
            idempotencyKey,
            matchers: webhookMatchers(saved.data.binding)
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .build();

export const mailboxTriggers = kind.options.map(event => {
  const [key, name] = families[event];
  return SlateTrigger.create(spec, { key, name })
    .triggerGroup(mailboxEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['documentId', 'mailboxId', 'tableId', 'status'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.event === event;
    })
    .map(async ({ input: { deliveryId, event, ...output } }) => ({
      type: event,
      id: deliveryId,
      output
    }))
    .build();
});
