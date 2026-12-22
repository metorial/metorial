import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const pageSize = 100;
const pageLimit = 5;
const overlapMs = 60 * 60 * 1000;
const time = z.string().refine(value => Number.isFinite(Date.parse(value)));
const rowSchema = z.object({
  transaction_ref: z.string().min(1),
  transaction_type: z.string().min(1),
  created_at: time,
  resp_status: z.string().nullish(),
  resp_file_size: z.number().nonnegative().nullish()
});
const pageSchema = z.object({
  status: z.literal('success'),
  transactions: z.array(rowSchema)
});
const kind = z.enum(['pdf.generated', 'pdf.webhook_delivery_failed', 'pdf.transaction_error']);
const outputSchema = z.object({
  transactionRef: z.string().min(1),
  createdAt: time,
  status: z.enum(['success', 'webhook_success', 'webhook_failed', 'error']),
  fileSizeBytes: z.number().nonnegative().optional()
});
const eventSchema = outputSchema.extend({ type: kind });

const eventId = (row: z.infer<typeof eventSchema>) => `${row.type}:${row.transactionRef}`;

export const transactionEvents = triggerGroup(spec, {
  key: 'pdf_transactions',
  name: 'PDF Transaction Events',
  description: 'Watch recorded PDF generation outcomes and callback delivery failures.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const client = new Client({ token: ctx.auth.token, region: ctx.config.region });
      const now = Date.now();
      const events = new Map<
        string,
        { payload: z.infer<typeof eventSchema>; idempotencyKey: string }
      >();

      for (let page = 0; page < pageLimit; page++) {
        const { transactions } = parseWithServiceError(
          pageSchema,
          await client.listTransactions({ limit: pageSize, offset: page * pageSize }),
          'CraftMyPDF returned an invalid transaction list.'
        );
        if (transactions.length > pageSize) {
          throw createApiServiceError('CraftMyPDF returned more transactions than requested.');
        }
        for (const row of transactions) {
          const created = Date.parse(row.created_at);
          if (row.transaction_type !== 'PDFGEN' || created < now - overlapMs || created > now)
            continue;

          const parsedStatus = outputSchema.shape.status.safeParse(row.resp_status);
          if (!parsedStatus.success) continue;
          const status = parsedStatus.data;

          const add = (type: z.infer<typeof kind>) => {
            const payload: z.infer<typeof eventSchema> = {
              type,
              transactionRef: row.transaction_ref,
              createdAt: row.created_at,
              status,
              ...(row.resp_file_size != null ? { fileSizeBytes: row.resp_file_size } : {})
            };
            const idempotencyKey = eventId(payload);
            events.set(idempotencyKey, { payload, idempotencyKey });
          };
          if (status === 'error') {
            add('pdf.transaction_error');
          } else {
            add('pdf.generated');
            if (status === 'webhook_failed') add('pdf.webhook_delivery_failed');
          }
        }
        if (transactions.length < pageSize) break;
        if (page === pageLimit - 1) ctx.warn('craftmypdf_transaction_poll_page_limit');
      }

      // Offset pages can shift as the provider records new transactions.
      return { events: [...events.values()] };
    }
  })
  .routingMatchers(async () => []) // Poll results belong to the connection being polled.
  .build();

const pdfTrigger = (key: string, name: string, type: z.infer<typeof kind>) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(transactionEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['transactionRef', 'status'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.type === type;
    })
    .map(async ctx => {
      const { type, ...output } = ctx.input;
      return { type, id: eventId(ctx.input), output };
    })
    .build();

export const pdfGenerated = pdfTrigger('pdf_generated', 'PDF Generated', 'pdf.generated');
export const pdfWebhookDeliveryFailed = pdfTrigger(
  'pdf_webhook_delivery_failed',
  'PDF Webhook Delivery Failed',
  'pdf.webhook_delivery_failed'
);
export const pdfTransactionError = pdfTrigger(
  'pdf_transaction_error',
  'PDF Transaction Error',
  'pdf.transaction_error'
);
