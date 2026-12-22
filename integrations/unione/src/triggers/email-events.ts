import { createHash, randomBytes } from 'node:crypto';
import {
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const statuses = [
  'delivered',
  'opened',
  'clicked',
  'unsubscribed',
  'subscribed',
  'soft_bounced',
  'hard_bounced',
  'spam'
];

const registration = z.object({ secret: z.string().min(32) });
const account = z.object({ userId: z.number(), projectId: z.string() });
const eventSchema = z.object({
  job_id: z.string().min(1),
  email: z.string().min(1),
  status: z.string().min(1),
  event_time: z.string().min(1),
  url: z.string().nullish(),
  // Loose on purpose: an empty value may arrive as an array.
  metadata: z.unknown().optional(),
  delivery_info: z.unknown().optional()
});
const envelope = z.object({
  events_by_user: z.array(
    z.object({
      user_id: z.number(),
      project_id: z.string().nullish(),
      events: z.array(z.object({ event_name: z.string(), event_data: z.unknown() }))
    })
  )
});
const outputSchema = z.object({
  jobId: z.string(),
  email: z.string(),
  status: z.string(),
  occurredAt: z.string(),
  url: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()),
  deliveryInfo: z.record(z.string(), z.unknown()).nullable()
});

const record = (value: unknown) =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const eventKey = (event: z.infer<typeof eventSchema>) =>
  createHash('sha256')
    .update(
      JSON.stringify([
        event.job_id,
        event.email,
        event.status,
        event.event_time,
        event.url ?? null
      ])
    )
    .digest('hex');
const matcher = (userId: number, projectId: string) => ({ userId, projectId });
const getAccount = async (client: Client) => {
  const info = await client.getSystemInfo();
  return parseWithServiceError(
    account,
    { userId: info.user_id, projectId: info.project_id ?? '' },
    'UniOne returned no valid account identity.'
  );
};
const createClient = (ctx: {
  auth: { token: string };
  config: { datacenter?: string };
}): Client => new Client({ token: ctx.auth.token, datacenter: ctx.config.datacenter });
const command = (method: string, body: Record<string, unknown>) =>
  [
    '```sh',
    [
      `curl 'https://api.unione.io/en/transactional/api/v1/webhook/${method}.json'`,
      "-H 'X-API-KEY: YOUR_API_KEY'",
      "-H 'Content-Type: application/json'",
      `-d '${JSON.stringify(body).replaceAll("'", '\\u0027')}'`
    ].join(' \\\n  '),
    '```'
  ].join('\n');

export const emailEvents = triggerGroup(spec, {
  key: 'email_events',
  name: 'Email Events',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: z.object({}),
      fullConfigSchema: registration,
      async setup({ input }) {
        const secret = randomBytes(32).toString('hex');
        const url = new URL(input.webhookUrl);
        url.searchParams.set('token', secret);
        return {
          webhookSetupDocument: [
            '1. Finish this setup first. UniOne tests the URL when the webhook is created.',
            '2. Run this command, replacing `YOUR_API_KEY` with the API key you connect. If your account is on a specific datacenter, use `eu1.unione.io` or `us1.unione.io` as the host.',
            command('set', {
              url: url.href,
              status: 'active',
              event_format: 'json_post',
              delivery_info: 1,
              single_event: 0,
              events: { email_status: statuses }
            }),
            '3. Keep the URL private. To stop deliveries, delete the webhook yourself with this command; disconnecting does not remove it.',
            command('delete', { url: url.href })
          ].join('\n\n'),
          partialWebhookRegistrationPayload: { secret }
        };
      },
      async finish({ input }) {
        return {
          webhookRegistrationPayload: parseWithServiceError(
            registration,
            input.partialWebhookRegistrationPayload,
            'The UniOne webhook setup is incomplete. Start the setup again.'
          )
        };
      }
    },
    process: async ctx => {
      const { request } = ctx.input;
      const skip = (reason: string, status: number) => {
        const code = `unione_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, body: '' });
      };
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      // UniOne checks that the URL answers a plain GET before saving it.
      if (request.method === 'GET') return { events: [], response: { status: 200, body: '' } };
      if (request.method !== 'POST') return skip('method_invalid', 405);
      const token = new URL(request.url).searchParams.get('token') ?? '';
      if (!timingSafeStringEqual(token, saved.data.secret)) return skip('token_invalid', 401);
      let body: unknown;
      try {
        body = JSON.parse(await request.text());
      } catch {
        return skip('json_invalid', 400);
      }
      const parsed = envelope.safeParse(body);
      if (!parsed.success) return skip('body_invalid', 400);
      const events = parsed.data.events_by_user
        .flatMap(user => user.events.map(item => ({ ...item, user })))
        .filter(event => event.event_name === 'transactional_email_status')
        .flatMap(item => {
          const event = eventSchema.safeParse(item.event_data);
          if (!event.success) {
            ctx.warn('unione_webhook_event_invalid');
            return [];
          }
          const { user_id: userId, project_id: projectId } = item.user;
          // An account key connection also receives the events of its projects.
          const matchers = [matcher(userId, projectId ?? '')];
          if (projectId) matchers.push(matcher(userId, ''));
          return [{ payload: event.data, idempotencyKey: eventKey(event.data), matchers }];
        });
      return { events, response: { status: 200, body: '' } };
    }
  })
  .routingMatchers(async ctx => {
    const { userId, projectId } = await getAccount(createClient(ctx));
    return [matcher(userId, projectId)];
  })
  .build();

export const emailStatusChanged = SlateTrigger.create(spec, {
  key: 'email_status_changed',
  name: 'Email Status Changed',
  description:
    'A sent email was delivered, opened, clicked, bounced, marked as spam, unsubscribed or resubscribed.'
})
  .triggerGroup(emailEvents)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['status', 'email', 'jobId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: `email.${input.status}`,
    id: eventKey(input),
    output: {
      jobId: input.job_id,
      email: input.email,
      status: input.status,
      occurredAt: input.event_time,
      url: input.url ?? null,
      metadata: record(input.metadata) ?? {},
      deliveryInfo: record(input.delivery_info)
    }
  }))
  .build();
