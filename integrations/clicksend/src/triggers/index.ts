import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { ClickSendClient } from '../lib/client';
import { spec } from '../spec';

const pageSize = 100;
const pageLimit = 50;
const windowSeconds = 12 * 60 * 60;
const timestamp = z.number().int().nonnegative();
const messageId = z.string().min(1).max(128);
const checkpoint = z.object({ since: timestamp });
// ClickSend's response schemas and examples disagree on these shapes, so both are read:
// https://developers.clicksend.com/docs/_spec/messaging/sms.json
const providerCode = z.union([z.string(), z.number().int()]).transform(String);
const inbound = z
  .object({
    message_id: messageId,
    // Only the value that is used gets validated, so the other cannot fail the poll.
    timestamp_send: z.unknown().optional(),
    timestamp: z.unknown().optional(),
    from: z.string(),
    to: z.string(),
    body: z.string(),
    original_message_id: z.string().nullish()
  })
  .transform((row, ctx) => {
    const receivedAt = timestamp.safeParse(row.timestamp_send ?? row.timestamp);
    if (!receivedAt.success) {
      ctx.addIssue({ code: 'custom', message: 'Missing or invalid inbound SMS timestamp.' });
      return z.NEVER;
    }
    return { ...row, receivedAt: receivedAt.data };
  });
const receipt = z.object({
  message_id: messageId,
  timestamp: timestamp,
  timestamp_send: timestamp.optional(),
  status_code: providerCode.pipe(z.string().min(1).max(32)),
  status_text: z.string(),
  error_code: providerCode.nullish(),
  error_text: z.string().nullish(),
  message_type: z.string().optional()
});
const inboundEvent = z.object({
  id: messageId,
  receivedAt: timestamp,
  from: z.string(),
  to: z.string(),
  body: z.string(),
  originalMessageId: z.string().optional()
});
const receiptEvent = z.object({
  messageId,
  occurredAt: timestamp,
  sentAt: timestamp.optional(),
  statusCode: z.string(),
  statusText: z.string(),
  errorCode: z.string().optional(),
  errorText: z.string().optional(),
  messageType: z.string().optional()
});
const receiptId = (row: z.infer<typeof receiptEvent>) =>
  `${row.messageId}:${row.statusCode}:${row.occurredAt}`;

async function pollInbox<Row, Payload>(
  read: (page: number) => Promise<unknown>,
  rowSchema: z.ZodType<Row>,
  map: (row: Row) => { payload: Payload; idempotencyKey: string; time: number },
  state: unknown
) {
  const schema = z.object({
    data: z.object({
      current_page: z.number().int().positive(),
      last_page: z.number().int().positive(),
      data: z.array(rowSchema).max(pageSize)
    })
  });
  const now = Math.floor(Date.now() / 1000);
  // The first poll only records its start time, so enabling does not replay the inbox.
  const since =
    state == null
      ? now
      : parseWithServiceError(checkpoint, state, 'Invalid ClickSend inbox checkpoint.').since;
  const events = new Map<string, { payload: Payload; idempotencyKey: string; time: number }>();
  let pages: number | undefined;
  for (let page = 1; page <= (pages ?? 1); page++) {
    const result = schema.safeParse(await read(page));
    if (!result.success || result.data.data.current_page !== page)
      throw createApiServiceError('ClickSend returned an invalid SMS inbox page.');
    const current = result.data.data;
    if (current.last_page > pageLimit)
      throw createApiServiceError(
        `ClickSend has more than ${pageLimit} unread inbox pages. Clear older inbox entries in ClickSend, then retry.`
      );
    if (pages !== undefined && current.last_page !== pages)
      throw createApiServiceError(
        'The ClickSend inbox changed during pagination. Retry the poll.'
      );
    pages = current.last_page;
    for (const row of current.data) {
      const event = map(row);
      if (event.time <= now && event.time > Math.max(since, now - windowSeconds))
        events.set(event.idempotencyKey, event);
    }
  }
  // The provider exposes mutable unread pages, not an event cursor. Re-scan the
  // complete bounded inbox and let delivery deduplication cover the 12-hour window.
  return {
    events: Array.from(events.values(), ({ payload, idempotencyKey }) => ({
      payload,
      idempotencyKey
    })),
    updatedState: { since }
  };
}

export const inboundSms = triggerGroup(spec, {
  key: 'inbound_sms',
  name: 'Inbound SMS',
  description: 'Reads recent messages from the ClickSend inbound SMS inbox.',
  eventSchema: inboundEvent
})
  .polling({
    intervalSeconds: 900,
    pollEvents: ctx => {
      const client = new ClickSendClient(ctx.auth);
      return pollInbox(
        page => client.getInboundSms({ page, limit: pageSize }),
        inbound,
        row => ({
          payload: {
            id: row.message_id,
            receivedAt: row.receivedAt,
            from: row.from,
            to: row.to,
            body: row.body,
            originalMessageId: row.original_message_id ?? undefined
          },
          idempotencyKey: row.message_id,
          time: row.receivedAt
        }),
        ctx.input.state
      );
    }
  })
  .routingMatchers(async ctx => [{ username: ctx.auth.username }])
  .build();

export const smsReceipts = triggerGroup(spec, {
  key: 'sms_receipts',
  name: 'SMS Receipts',
  description: 'Reads recent SMS delivery reports from the ClickSend receipt inbox.',
  eventSchema: receiptEvent
})
  .polling({
    intervalSeconds: 900,
    pollEvents: ctx => {
      const client = new ClickSendClient(ctx.auth);
      return pollInbox(
        page => client.getSmsReceipts({ page, limit: pageSize }),
        receipt,
        row => {
          const payload = {
            messageId: row.message_id,
            occurredAt: row.timestamp,
            sentAt: row.timestamp_send,
            statusCode: row.status_code,
            statusText: row.status_text,
            errorCode: row.error_code ?? undefined,
            errorText: row.error_text ?? undefined,
            messageType: row.message_type
          };
          return { payload, idempotencyKey: receiptId(payload), time: row.timestamp };
        },
        ctx.input.state
      );
    }
  })
  .routingMatchers(async ctx => [{ username: ctx.auth.username }])
  .build();

export const smsReceived = SlateTrigger.create(spec, {
  key: 'sms_received',
  name: 'SMS Received'
})
  .triggerGroup(inboundSms)
  .input(inboundEvent)
  .output(inboundEvent)
  .eventAttributes(['id', 'from', 'to'])
  .matches(payload => inboundEvent.safeParse(payload).success)
  .map(async ({ input }) => ({ id: input.id, type: 'sms.received', output: input }))
  .build();

export const smsReceiptReceived = SlateTrigger.create(spec, {
  key: 'sms_receipt_received',
  name: 'SMS Receipt Received'
})
  .triggerGroup(smsReceipts)
  .input(receiptEvent)
  .output(receiptEvent)
  .eventAttributes(['messageId', 'statusCode', 'messageType'])
  .matches(payload => receiptEvent.safeParse(payload).success)
  .map(async ({ input }) => ({
    id: receiptId(input),
    type: 'sms.receipt_received',
    output: input
  }))
  .build();
