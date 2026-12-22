import { createHash, randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { spec } from '../spec';

const secretHeader = 'x-webhook-secret';
const subscriptionStatuses = ['UNSUBSCRIBED', 'SUBSCRIPTION_CHANGED'];

const userConfig = z.object({
  apiKey: z
    .string()
    .min(1)
    .describe(
      'The same API key this connection uses. It links the webhook to your connection.'
    )
});
const secret = z.string().min(32);
const registration = z.object({ secret, connection: z.string().min(1) });
const eventSchema = z.looseObject({
  activityStatus: z.string().min(1),
  activityDateTime: z.string().nullish()
});
const outputSchema = z.object({
  status: z.string(),
  occurredAt: z.string().nullable(),
  channel: z.string().nullable(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  contactId: z.number().nullable(),
  externalCustomerId: z.string().nullable(),
  messageId: z.number().nullable(),
  messageName: z.string().nullable(),
  link: z.string().nullable(),
  statusDescription: z.string().nullable(),
  data: z.record(z.string(), z.unknown())
});

const text = (value: unknown) => (typeof value === 'string' && value ? value : null);
const num = (value: unknown) => (typeof value === 'number' ? value : null);
const eventKey = (event: z.infer<typeof eventSchema>) =>
  createHash('sha256')
    .update(
      JSON.stringify(
        [
          'iid',
          'messageInstanceId',
          'messageId',
          'contactId',
          'email',
          'sms',
          'activityStatus',
          'activityDateTime',
          'clickEventLink'
        ].map(field => event[field] ?? null)
      )
    )
    .digest('hex');

export const activityEvents = triggerGroup(spec, {
  key: 'message_activity_events',
  name: 'Message Activity Events',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: userConfig,
      fullConfigSchema: registration,
      async setup({ input }) {
        const generated = randomBytes(32).toString('hex');
        return {
          webhookSetupDocument: [
            '1. Complete this setup first, entering your eSputnik API key, so the endpoint accepts requests.',
            '2. In eSputnik, open the account settings, then **Data export** > **New data export** > **Webhook**.',
            `3. Enter this webhook URL: \`${input.webhookUrl}\``,
            `4. Add a header with the key \`X-Webhook-Secret\` and the value \`${generated}\`.`,
            '5. Select the activity statuses you want to receive and save.'
          ].join('\n\n'),
          partialWebhookRegistrationPayload: { secret: generated }
        };
      },
      async finish({ input }) {
        const values = parseWithServiceError(
          userConfig.extend({ secret }),
          {
            ...input.partialWebhookRegistrationPayload,
            ...input.userWebhookRegistrationPayload
          },
          'Enter your eSputnik API key in the apiKey field.'
        );
        if (!input.webhookUrl.startsWith('https://'))
          throw createApiServiceError('Use an HTTPS destination for eSputnik webhooks.');
        return {
          webhookRegistrationPayload: {
            secret: values.secret,
            connection: seenEntryKey(values.apiKey)
          }
        };
      }
    },
    async process(ctx) {
      const { request } = ctx.input;
      const skip = (reason: string, status: number) => {
        const code = `esputnik_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, body: '' });
      };
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      // eSputnik checks that the URL is reachable with an empty GET while it is being entered.
      if (request.method === 'GET') return { events: [], response: { status: 200, body: '' } };
      if (request.method !== 'POST') return skip('method_invalid', 405);
      if (!timingSafeStringEqual(request.headers.get(secretHeader) ?? '', saved.data.secret))
        return skip('secret_invalid', 401);
      let body: unknown;
      try {
        body = JSON.parse(await request.text());
      } catch {
        return skip('json_invalid', 400);
      }
      if (!Array.isArray(body)) return skip('body_invalid', 400);
      const events = body.flatMap(item => {
        const event = eventSchema.safeParse(item);
        if (!event.success) {
          ctx.warn('esputnik_webhook_event_invalid');
          return [];
        }
        return [
          {
            payload: event.data,
            matchers: [{ connection: saved.data.connection }],
            idempotencyKey: eventKey(event.data)
          }
        ];
      });
      return { events, response: { status: 200, body: '' } };
    }
  })
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .build();

export const activityTriggers = [
  {
    subscription: false,
    key: 'message_activity',
    name: 'Message Activity',
    type: 'message',
    description: 'A message was sent, delivered, undelivered, read, clicked or marked as spam.'
  },
  {
    subscription: true,
    key: 'subscription_changed',
    name: 'Subscription Changed',
    type: 'subscription',
    description: 'A contact unsubscribed or changed their subscriptions.'
  }
].map(({ subscription, key, name, type, description }) =>
  SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(activityEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['status', 'channel', 'contactId'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return (
        event.success &&
        subscriptionStatuses.includes(event.data.activityStatus) === subscription
      );
    })
    .map(async ({ input }) => ({
      type: `${type}.${input.activityStatus.toLowerCase()}`,
      id: eventKey(input),
      output: {
        status: input.activityStatus,
        occurredAt: input.activityDateTime ?? null,
        channel: text(input.mediaType),
        email: text(input.email),
        phone: text(input.sms),
        contactId: num(input.contactId),
        externalCustomerId: text(input.externalCustomerId),
        messageId: num(input.messageId),
        messageName: text(input.messageName),
        link: text(input.clickEventLink),
        statusDescription: text(input.statusDescription),
        data: input
      }
    }))
    .build()
);
