import { createHash, randomBytes } from 'node:crypto';
import {
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { UnisenderClient } from '../lib/client';
import { spec } from '../spec';

const hookEvents = {
  subscribe: '*',
  unsubscribe: '*',
  campaign_status: '*',
  email_status: [
    'ok_sent',
    'ok_delivered',
    'ok_read',
    'ok_link_visited',
    'ok_unsubscribed',
    'ok_spam_folder',
    'ok_fbl',
    'err_will_retry',
    'err_user_unknown',
    'err_user_inactive',
    'err_mailbox_full',
    'err_mailbox_discarded',
    'err_spam_rejected',
    'err_blacklisted',
    'err_domain_inactive',
    'err_unreachable',
    'err_delivery_failed',
    'err_resend',
    'err_internal',
    'err_no_dns',
    'err_no_smtp',
    'err_destination_misconfigured',
    'err_too_large',
    'err_giveup',
    'err_spam_removed',
    'err_spam_may_retry',
    'err_skip_letter',
    'err_spam_skipped',
    'err_unsubscribed',
    'err_src_invalid',
    'err_dest_invalid',
    'err_not_allowed',
    'err_over_quota',
    'err_not_available',
    'err_lost',
    'skip_dup_unreachable',
    'skip_dup_temp_unreachable',
    'skip_dup_mailbox_full'
  ].join(',')
};
const names = ['email_status', 'subscribe', 'unsubscribe', 'campaign_status'] as const;

const account = z.object({ login: z.string().min(1) });
const registration = z.object({ secret: z.string().min(32) });
const eventSchema = z.object({
  name: z.enum(names),
  time: z.string().min(1),
  data: z.record(z.string(), z.unknown())
});
const envelope = z.object({
  events_by_user: z.array(
    z.object({
      login: z.string(),
      events: z.array(
        z.object({ event_name: z.string(), event_time: z.string(), event_data: z.unknown() })
      )
    })
  )
});
type Event = z.infer<typeof eventSchema>;

const text = (value: unknown) =>
  typeof value === 'string' || typeof value === 'number' ? String(value) || null : null;
const list = (value: unknown) => (Array.isArray(value) ? value.map(String) : []);
const eventKey = (event: Event) =>
  createHash('sha256')
    .update(JSON.stringify([event.name, event.time, event.data]))
    .digest('hex');
const createClient = (ctx: { auth: { token: string }; config: { locale?: string } }) =>
  new UnisenderClient({ token: ctx.auth.token, locale: ctx.config.locale });
const quote = (value: string) => `'${value.replaceAll("'", '%27')}'`;
const command = (method: string, parameters: string[]) =>
  [
    '```sh',
    [
      `curl ${quote(`https://api.unisender.com/en/api/${method}`)}`,
      "--data-urlencode 'format=json'",
      "--data-urlencode 'api_key=YOUR_API_KEY'",
      ...parameters.map(parameter => `--data-urlencode ${quote(parameter)}`)
    ].join(' \\\n  '),
    '```'
  ].join('\n');

export const accountEvents = triggerGroup(spec, {
  key: 'account_events',
  name: 'Account Events',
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
        const hook = `hook_url=${url.href}`;
        return {
          webhookSetupDocument: [
            '1. Finish this setup first. Unisender tests the URL when the webhook is created.',
            '2. Run this command, replacing `YOUR_API_KEY` with the API key of the account you connect. A successful response has no `error` field.',
            command('setHook', [
              hook,
              'event_format=json_post',
              ...Object.entries(hookEvents).map(([name, value]) => `events[${name}]=${value}`),
              'single_event=0',
              'status=active'
            ]),
            '3. Keep the URL private. To stop deliveries, delete the webhook yourself with this command; disconnecting does not remove it.',
            command('removeHook', [hook])
          ].join('\n\n'),
          partialWebhookRegistrationPayload: { secret }
        };
      },
      async finish({ input }) {
        return {
          webhookRegistrationPayload: parseWithServiceError(
            registration,
            input.partialWebhookRegistrationPayload,
            'The Unisender webhook setup is incomplete. Start the setup again.'
          )
        };
      }
    },
    process: async ctx => {
      const { request } = ctx.input;
      const skip = (reason: string, status: number) => {
        const code = `unisender_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, body: '' });
      };
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      // Unisender checks that the URL answers an empty GET before saving it.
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
        .flatMap(user => user.events.map(item => ({ ...item, login: user.login })))
        .flatMap(item => {
          const event = eventSchema.safeParse({
            name: item.event_name,
            time: item.event_time,
            data: item.event_data
          });
          if (!event.success) {
            ctx.warn('unisender_webhook_event_ignored');
            return [];
          }
          return [
            {
              payload: event.data,
              idempotencyKey: eventKey(event.data),
              matchers: [{ login: item.login }]
            }
          ];
        });
      return { events, response: { status: 200, body: '' } };
    }
  })
  .routingMatchers(async ctx => [
    {
      login: parseWithServiceError(
        account,
        await createClient(ctx).getUserInfo(),
        'Unisender returned no account login.'
      ).login
    }
  ])
  .build();

const matches = (accepted: readonly Event['name'][]) => (payload: unknown) => {
  const event = eventSchema.safeParse(payload);
  return event.success && accepted.includes(event.data.name);
};

export const emailStatusChanged = SlateTrigger.create(spec, {
  key: 'email_status_changed',
  name: 'Email Status Changed',
  description:
    'The delivery status of an email changed, such as delivered, opened, clicked or failed.'
})
  .triggerGroup(accountEvents)
  .input(eventSchema)
  .output(
    z.object({
      email: z.string().nullable(),
      status: z.string().nullable(),
      emailId: z.string().nullable(),
      campaignId: z.string().nullable(),
      link: z.string().nullable(),
      occurredAt: z.string()
    })
  )
  .eventAttributes(['status', 'email', 'campaignId'])
  .matches(matches(['email_status']))
  .map(async ({ input }) => ({
    type: 'email.status_changed',
    id: eventKey(input),
    output: {
      email: text(input.data.email),
      status: text(input.data.status),
      emailId: text(input.data.email_id),
      campaignId: text(input.data.campaign_id),
      link: text(input.data.link),
      occurredAt: input.time
    }
  }))
  .build();

export const subscriptionChanged = SlateTrigger.create(spec, {
  key: 'subscription_changed',
  name: 'Subscription Changed',
  description: 'A contact subscribed to or unsubscribed from a list.'
})
  .triggerGroup(accountEvents)
  .input(eventSchema)
  .output(
    z.object({
      action: z.enum(['subscribed', 'unsubscribed']),
      email: z.string().nullable(),
      phone: z.string().nullable(),
      listIds: z.array(z.string()),
      campaignId: z.string().nullable(),
      occurredAt: z.string()
    })
  )
  .eventAttributes(['action', 'email'])
  .matches(matches(['subscribe', 'unsubscribe']))
  .map(async ({ input }) => {
    const subscribed = input.name === 'subscribe';
    const action = subscribed ? ('subscribed' as const) : ('unsubscribed' as const);
    return {
      type: `contact.${action}`,
      id: eventKey(input),
      output: {
        action,
        email: text(input.data.email),
        phone: text(input.data.phone),
        listIds: list(
          subscribed ? input.data.subscribed_list_ids : input.data.just_unsubscribed_list_ids
        ),
        campaignId: text(input.data.campaign_id),
        occurredAt: input.time
      }
    };
  })
  .build();

export const campaignStatusChanged = SlateTrigger.create(spec, {
  key: 'campaign_status_changed',
  name: 'Campaign Status Changed',
  description: 'The status of a campaign changed.'
})
  .triggerGroup(accountEvents)
  .input(eventSchema)
  .output(
    z.object({
      campaignId: z.string().nullable(),
      status: z.string().nullable(),
      contactCount: z.string().nullable(),
      occurredAt: z.string()
    })
  )
  .eventAttributes(['campaignId', 'status'])
  .matches(matches(['campaign_status']))
  .map(async ({ input }) => ({
    type: 'campaign.status_changed',
    id: eventKey(input),
    output: {
      campaignId: text(input.data.campaign_id),
      status: text(input.data.status),
      contactCount: text(input.data.contact_count),
      occurredAt: input.time
    }
  }))
  .build();
