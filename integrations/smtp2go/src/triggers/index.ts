import { createHash } from 'node:crypto';
import {
  isApiErrorRecord,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { spec } from '../spec';
import {
  emailEvents,
  hookId,
  listTargets,
  register,
  registration,
  unregister
} from './registration';

const emailEvent = z.enum(emailEvents);
const smsDelivery = z.enum([
  'sms_delivered',
  'sms_failed',
  'sms_rejected',
  'sms_sending',
  'sms_submitted'
]);
const smsOptOut = z.literal('sms_opt_out');
const smsEvent = z.union([smsDelivery, smsOptOut]);
const timestamp = z.union([z.string().min(1), z.number()]);
const text = z.string().nullish();
const emailBody = z.object({
  event: emailEvent,
  email_id: text,
  'message-id': text,
  time: timestamp,
  sender: text,
  rcpt: text,
  subject: text,
  bounce: text,
  message: text,
  context: z.unknown().optional()
});
const smsBody = z.object({
  event: smsDelivery,
  message_id: z.union([z.string().min(1), z.number()]),
  destination_number: z.string().min(1),
  source_number: text,
  received_timestamp: timestamp,
  submitted_timestamp: timestamp.nullish(),
  status_code: z.union([z.string(), z.number()]).nullish()
});
const optOutBody = z.object({
  event: smsOptOut,
  source_number: z.string().min(1),
  destination_number: z.string().min(1),
  date_received: timestamp
});
const emailOutput = z.object({
  id: z.string().min(1),
  event: emailEvent,
  emailId: z.string().optional(),
  messageId: z.string().optional(),
  occurredAt: z.string().min(1),
  sender: z.string().optional(),
  recipient: z.string().optional(),
  subject: z.string().optional(),
  bounceType: z.string().optional(),
  message: z.string().optional()
});
const smsOutput = z.object({
  id: z.string().min(1),
  event: smsEvent,
  messageId: z.string().optional(),
  occurredAt: z.string().min(1),
  from: z.string().optional(),
  to: z.string().min(1),
  submittedAt: z.string().optional(),
  statusCode: z.string().optional()
});
const envelope = z.object({ id: hookId, event: z.string().min(1) });
const eventSchema = z.union([emailOutput, smsOutput]);
const idFor = (values: unknown[]) =>
  createHash('sha256').update(JSON.stringify(values)).digest('hex');
// SMTP2GO does not define a fixed context shape. Canonicalize JSON objects so a
// retry with the same values in a different property order keeps the same key.
const contextForId = (value: unknown) =>
  JSON.stringify(value, (_key, item) =>
    isApiErrorRecord(item) && !Array.isArray(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map(key => [key, item[key]])
        )
      : item
  );
const optional = (value: string | number | null | undefined) =>
  value != null && value !== '' ? String(value) : undefined;

function mapPayload(
  id: number,
  event: string,
  raw: unknown
): z.infer<typeof eventSchema> | null {
  if (emailEvent.safeParse(event).success) {
    const parsed = emailBody.safeParse(raw);
    if (!parsed.success) return null;
    const row = parsed.data;
    let context: string | undefined;
    if (row.context != null) {
      try {
        context = contextForId(row.context);
      } catch {
        return null;
      }
    }
    return {
      id: idFor([
        id,
        row.event,
        String(row.time),
        row.email_id ?? '',
        row['message-id'] ?? '',
        row.rcpt ?? '',
        row.bounce ?? '',
        ...(context === undefined ? [] : [context])
      ]),
      event: row.event,
      emailId: optional(row.email_id),
      messageId: optional(row['message-id']),
      occurredAt: String(row.time),
      sender: optional(row.sender),
      recipient: optional(row.rcpt),
      subject: optional(row.subject),
      bounceType: optional(row.bounce),
      message: optional(row.message)
    };
  }
  if (event === 'sms_opt_out') {
    const parsed = optOutBody.safeParse(raw);
    if (!parsed.success) return null;
    const row = parsed.data;
    return {
      id: idFor([
        id,
        row.event,
        String(row.date_received),
        row.source_number,
        row.destination_number
      ]),
      event: row.event,
      occurredAt: String(row.date_received),
      from: row.source_number,
      to: row.destination_number
    };
  }
  const parsed = smsBody.safeParse(raw);
  if (!parsed.success) return null;
  const row = parsed.data;
  return {
    id: idFor([
      id,
      row.event,
      String(row.received_timestamp),
      String(row.message_id),
      row.destination_number
    ]),
    event: row.event,
    messageId: String(row.message_id),
    occurredAt: String(row.received_timestamp),
    from: optional(row.source_number),
    to: row.destination_number,
    submittedAt: optional(row.submitted_timestamp),
    statusCode: optional(row.status_code)
  };
}

export const messagingEvents = triggerGroup(spec, {
  key: 'messaging_events',
  name: 'Messaging Events',
  description: 'Receives SMTP2GO email and SMS events for the connected account.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: listTargets,
      webhookRegister: register,
      webhookUnregister: unregister
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `smtp2go_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const authorization = request.headers.get('authorization');
      if (
        !authorization ||
        !/^Bearer [a-f0-9]{64}$/.test(authorization) ||
        !timingSafeStringEqual(`Bearer ${saved.data.secret}`, authorization)
      )
        return skip('secret_invalid', 401);
      let raw: unknown;
      try {
        raw = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return skip('json_invalid', 400);
      }
      const header = envelope.safeParse(raw);
      if (!header.success) return skip('envelope_invalid', 400);
      const { id, event } = header.data;
      if (id !== saved.data.id) return skip('hook_mismatch', 403);
      if (!emailEvent.safeParse(event).success && !smsEvent.safeParse(event).success)
        return skip('event_unsupported', 200);
      const payload = mapPayload(id, event, raw);
      if (!payload) return skip('event_invalid', 400);
      return {
        events: [{ payload, idempotencyKey: payload.id, matchers: [] }],
        response: { status: 200, body: '' }
      };
    }
  })
  // Automatic webhook targets route through subscriptions.
  .routingMatchers(async () => [])
  .build();

export const emailEventReceived = SlateTrigger.create(spec, {
  key: 'email_event_received',
  name: 'Email Event Received'
})
  .triggerGroup(messagingEvents)
  .input(emailOutput)
  .output(emailOutput)
  .eventAttributes(['emailId', 'messageId', 'event', 'recipient'])
  .matches(payload => emailOutput.safeParse(payload).success)
  .map(async ({ input }) => ({ id: input.id, type: `email.${input.event}`, output: input }))
  .build();

export const smsEventReceived = SlateTrigger.create(spec, {
  key: 'sms_event_received',
  name: 'SMS Event Received'
})
  .triggerGroup(messagingEvents)
  .input(smsOutput)
  .output(smsOutput)
  .eventAttributes(['messageId', 'event', 'to'])
  .matches(payload => smsOutput.safeParse(payload).success)
  .map(async ({ input }) => ({
    id: input.id,
    type: `sms.${input.event.slice(4)}`,
    output: input
  }))
  .build();
