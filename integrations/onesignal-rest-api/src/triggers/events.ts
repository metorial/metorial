import { Buffer } from 'node:buffer';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  skipWebhook,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { spec } from '../spec';

const engagementKinds = [
  'message.push.clicked',
  'message.iam.clicked',
  'message.email.opened',
  'message.email.clicked',
  'message.live_activity.clicked'
];
const problemKinds = [
  'message.push.failed',
  'message.push.unsubscribed',
  'message.email.bounced',
  'message.email.failed',
  'message.email.suppressed',
  'message.email.unsubscribed',
  'message.email.reported_as_spam',
  'message.sms.failed',
  'message.sms.undelivered',
  'message.live_activity.failed',
  'message.live_activity.unsubscribed'
];
const userConfigSchema = z.object({
  apiKey: z
    .string()
    .trim()
    .min(1)
    .describe('The same API key as the connection, used to route events to it.')
});
const registrationSchema = z.object({ connection: z.string(), secret: z.string().min(32) });
const optional = z.string().nullish();
const eventSchema = z.object({
  kind: z.string().min(1),
  eventId: z.string().min(1),
  timestamp: z.union([z.string(), z.number()]).nullish(),
  appId: optional,
  subscriptionId: optional,
  deviceType: optional,
  oneSignalId: optional,
  externalId: optional,
  messageId: optional,
  templateId: optional,
  failureReason: optional
});
const bodyTemplate = JSON.stringify(
  {
    kind: '{{ event.kind }}',
    eventId: '{{ event.id }}',
    timestamp: '{{ event.timestamp }}',
    appId: '{{ event.app_id }}',
    subscriptionId: '{{ event.subscription_id }}',
    deviceType: '{{ event.subscription_device_type }}',
    oneSignalId: '{{ event.onesignal_id }}',
    externalId: '{{ event.external_id }}',
    messageId: '{{ message.id }}',
    templateId: '{{ message.template_id }}',
    failureReason: '{{ event.data.failure_reason }}'
  },
  null,
  2
);

export const messageEvents = triggerGroup(spec, {
  key: 'message_events',
  name: 'Message Events',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema,
      fullConfigSchema: registrationSchema,
      async setup({ input }) {
        const secret = randomBytes(32).toString('hex');
        return {
          webhookSetupDocument: [
            '1. Event Streams must be enabled for your OneSignal app. Go to **Data > Event streams > New Event Stream**.',
            '2. Select the click, open, failure, bounce, and unsubscribe events you want.',
            `3. Set the method to **POST** and the URL to \`${input.webhookUrl}\`.`,
            `4. Add the header \`Authorization\` with the value \`Bearer ${secret}\`.`,
            `5. Choose a custom body and paste:\n\n\`\`\`json\n${bodyTemplate}\n\`\`\``,
            '6. Enter your API key here and complete this setup, then send a test and set the stream live.'
          ].join('\n\n'),
          partialWebhookRegistrationPayload: { secret }
        };
      },
      async finish({ input }) {
        const { apiKey } = parseWithServiceError(
          userConfigSchema,
          input.userWebhookRegistrationPayload,
          'Enter your OneSignal API key.'
        );
        const saved = registrationSchema.safeParse({
          ...input.partialWebhookRegistrationPayload,
          connection: seenEntryKey(apiKey)
        });
        if (!saved.success)
          throw createApiServiceError('Restart the OneSignal webhook setup.');
        return { webhookRegistrationPayload: saved.data };
      }
    },
    async process(ctx) {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number) => {
        const code = `onesignal_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, body: '' });
      };
      const saved = registrationSchema.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405);
      const expected = Buffer.from(`Bearer ${saved.data.secret}`);
      const received = Buffer.from(request.headers.get('authorization') ?? '');
      if (expected.length !== received.length || !timingSafeEqual(expected, received))
        return skip('secret_invalid', 401);
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return skip('json_invalid', 400);
      }
      const event = eventSchema.safeParse(body);
      if (!event.success) return skip('event_invalid', 400);
      return {
        events: [
          {
            payload: event.data,
            matchers: [{ connection: saved.data.connection }],
            idempotencyKey: event.data.eventId
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ({ auth }) => [{ connection: seenEntryKey(auth.token.trim()) }])
  .build();

const createMessageTrigger = (
  key: string,
  name: string,
  description: string,
  kinds: string[]
) =>
  SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(messageEvents)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['kind', 'messageId'])
    .matches(value => {
      const event = eventSchema.safeParse(value);
      return event.success && kinds.includes(event.data.kind);
    })
    .map(async ({ input }) => ({ type: input.kind, id: input.eventId, output: input }))
    .build();

export const messageEngagement = createMessageTrigger(
  'message_engagement',
  'Message Opened or Clicked',
  'A recipient opened an email or clicked a message.',
  engagementKinds
);

export const messageDeliveryProblem = createMessageTrigger(
  'message_delivery_problem',
  'Message Failed or Unsubscribed',
  'A message failed or bounced, or the recipient unsubscribed or reported it as spam.',
  problemKinds
);
