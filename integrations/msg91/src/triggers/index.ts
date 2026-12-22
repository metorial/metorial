import {
  createApiServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { spec } from '../spec';
import { reportMatcher, reportSecret } from './identity';

const userId = z.string().regex(/^\d{1,32}$/);
const registration = z.object({
  userId: userId.meta({
    title: 'MSG91 user ID',
    description:
      'Numeric userId from a delivery report for the MSG91 account configuring this webhook.'
  }),
  secret: reportSecret
});
const dataFields = [
  'userId',
  'requestId',
  'telNum',
  'status',
  'senderId',
  'deliveryTime',
  'failureReason'
] as const;
const bodyTemplate = JSON.stringify(
  Object.fromEntries(dataFields.map(key => [key, `{{${key}}}`]))
);
const envelope = z.object({
  userId,
  requestId: z.string().min(1).max(64),
  telNum: z.string().min(1).max(32),
  status: z.string().min(1),
  senderId: z.string().optional(),
  deliveryTime: z.string().optional(),
  failureReason: z.string().optional()
});
const deliveryStatus = z.enum(['1', '2', '9', '16', '17', '20', '25']);
const eventSchema = z.object({
  requestId: envelope.shape.requestId,
  recipient: envelope.shape.telNum,
  status: deliveryStatus,
  senderId: z.string().optional(),
  deliveryTime: z.string().optional(),
  failureReason: z.string().optional()
});
const eventId = (row: z.infer<typeof eventSchema>) =>
  `${row.requestId}:${row.recipient}:${row.status}`;

export const smsDeliveryReports = triggerGroup(spec, {
  key: 'sms_delivery_reports',
  name: 'SMS Delivery Reports',
  description: 'Receives final SMS delivery reports from MSG91 Webhook (New).',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registration,
      fullConfigSchema: registration,
      setup: async ctx => ({
        partialWebhookRegistrationPayload: {},
        webhookSetupDocument: [
          '1. Use the numeric `userId` from a delivery report for this MSG91 account. Generate a unique 32-byte random secret in lowercase hex. Set the same secret on the MSG91 connection that should receive reports; this is not your MSG91 Authkey.',
          '2. Complete this setup before creating, saving, or testing the MSG91 webhook. The URL rejects requests until setup is complete.',
          `3. In MSG91 go to **SMS → Webhook (New) → Create Webhook**. Select **SMS → On Report Received**, use the URL \`${ctx.input.webhookUrl}\`, and set the JSON data parameters to:`,
          '',
          `    ${bodyTemplate}`,
          '',
          '4. Under **Headers** add `X-MSG91-Webhook-Secret` with your dedicated secret as its value, then click **Create**. Disable or delete this webhook in MSG91 to stop deliveries.'
        ].join('\n')
      }),
      finish: async ctx => {
        const saved = registration.safeParse({
          ...ctx.input.partialWebhookRegistrationPayload,
          ...ctx.input.userWebhookRegistrationPayload
        });
        if (!saved.success)
          throw createApiServiceError(
            'Provide the numeric MSG91 user ID and a 64-character hexadecimal SMS webhook secret.'
          );
        return { webhookRegistrationPayload: saved.data };
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `msg91_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const credential = request.headers.get('x-msg91-webhook-secret');
      if (
        !reportSecret.safeParse(credential).success ||
        !timingSafeStringEqual(saved.data.secret, credential)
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
      const result = envelope.safeParse(raw);
      if (!result.success) return skip('envelope_invalid', 400);
      const row = result.data;
      if (row.userId !== saved.data.userId) return skip('user_mismatch', 403);
      const status = deliveryStatus.safeParse(row.status);
      if (!status.success) return skip('status_unsupported', 200);
      const payload = {
        requestId: row.requestId,
        recipient: row.telNum,
        status: status.data,
        senderId: row.senderId || undefined,
        deliveryTime: row.deliveryTime || undefined,
        failureReason: row.failureReason || undefined
      };
      return {
        events: [
          {
            payload,
            idempotencyKey: eventId(payload),
            matchers: [reportMatcher(saved.data.secret)]
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx => {
    const secret = reportSecret.safeParse(ctx.auth.smsWebhookSecret);
    return secret.success ? [reportMatcher(secret.data)] : [];
  })
  .build();

export const smsDeliveryReported = SlateTrigger.create(spec, {
  key: 'sms_delivery_reported',
  name: 'SMS Delivery Reported',
  description: 'MSG91 received a final delivery status for an SMS recipient.'
})
  .triggerGroup(smsDeliveryReports)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['requestId', 'senderId', 'status'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    id: eventId(input),
    type: 'sms.delivery_reported',
    output: input
  }))
  .build();
