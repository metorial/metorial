import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  skipWebhook,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

let tokenParam = 'receiver_token';

let rowSchema = z.looseObject({
  event: z.string(),
  time: z.string(),
  description: z.string().nullish(),
  check: z.looseObject({
    token: z.string().min(1),
    url: z.string().nullish(),
    alias: z.string().nullish()
  }),
  downtime: z.record(z.string(), z.unknown()).nullish(),
  ssl: z.record(z.string(), z.unknown()).nullish(),
  domain: z.record(z.string(), z.unknown()).nullish()
});
let registrationSchema = z.object({
  recipientId: z.string().min(1),
  secret: z.string().min(1)
});
let outputSchema = z.object({
  eventType: z.string(),
  occurredAt: z.string(),
  description: z.string().nullable(),
  checkToken: z.string(),
  checkUrl: z.string().nullable(),
  checkAlias: z.string().nullable(),
  downtime: z.record(z.string(), z.unknown()).nullable(),
  ssl: z.record(z.string(), z.unknown()).nullable(),
  domain: z.record(z.string(), z.unknown()).nullable()
});

let triggerTypes = [
  { key: 'check_down', name: 'Check Down', events: ['check.down'] },
  { key: 'check_up', name: 'Check Recovered', events: ['check.up'] },
  {
    key: 'certificate_or_domain_alert',
    name: 'Certificate or Domain Alert',
    events: ['check.ssl_invalid', 'check.ssl_expiration', 'check.domain_expiration']
  }
];
let supported = triggerTypes.flatMap(trigger => trigger.events);

// Monitored URLs can carry a basic auth login.
let withoutLogin = (value: string) =>
  value.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/?#\s]*@/gi, '$1');

let identifier = (token: string) => `updown:account:${seenEntryKey(token)}`;

export let checkEvents = triggerGroup(spec, {
  key: 'check_events',
  name: 'Check Events',
  eventSchema: rowSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => ({
        targets: [
          {
            name: 'Updown.io account',
            webhookTargetIdentifier: identifier(ctx.auth.token),
            webhookTargetPayload: {},
            metadata: {},
            targetOwnership: 'single_user' as const
          }
        ],
        nextPageToken: null
      }),
      webhookRegister: async ctx => {
        let secret = randomBytes(32).toString('hex');
        let url = new URL(ctx.input.webhookUrl);
        url.searchParams.set(tokenParam, secret);
        let recipient = await new Client(ctx.auth).createRecipient({
          type: 'webhook',
          value: url.toString(),
          selected: true
        });
        return {
          webhookRegistrationIdentifier: recipient.recipientId,
          webhookRegistrationPayload: { recipientId: recipient.recipientId, secret }
        };
      },
      webhookUnregister: async ctx => {
        let saved = parseWithServiceError(
          registrationSchema,
          ctx.input.webhookRegistrationPayload,
          'The saved Updown.io webhook registration is invalid.'
        );
        try {
          await new Client(ctx.auth).deleteRecipient(saved.recipientId);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
        }
      }
    },
    process: async ctx => {
      let saved = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return skipWebhook('updown_registration_invalid', { status: 500 });
      let received = Buffer.from(
        new URL(ctx.input.request.url).searchParams.get(tokenParam) ?? ''
      );
      let expected = Buffer.from(saved.data.secret);
      if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
        return skipWebhook('updown_token_invalid', { status: 401 });
      }
      let body: unknown;
      try {
        body = JSON.parse(await ctx.input.request.text());
      } catch {
        return skipWebhook('updown_body_invalid', { status: 400 });
      }
      if (!Array.isArray(body)) return skipWebhook('updown_body_invalid', { status: 400 });
      let events = body.flatMap(item => {
        let row = rowSchema.safeParse(item);
        if (!row.success || !supported.includes(row.data.event)) return [];
        // Request headers and bodies hold the credentials used to reach the monitored site.
        let { custom_headers: _headers, http_body: _body, ...check } = row.data.check;
        let payload = {
          ...row.data,
          description: row.data.description && withoutLogin(row.data.description),
          check: { ...check, url: check.url && withoutLogin(check.url) }
        };
        return [
          {
            payload,
            idempotencyKey: `${row.data.event}:${row.data.check.token}:${row.data.time}`,
            matchers: []
          }
        ];
      });
      return { events, response: { status: 200 } };
    }
  })
  .routingMatchers(async () => [])
  .build();

export let checkTriggers = triggerTypes.map(({ key, name, events }) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(checkEvents)
    .input(rowSchema)
    .output(outputSchema)
    .eventAttributes(['eventType', 'checkToken'])
    .matches(payload => {
      let parsed = rowSchema.safeParse(payload);
      return parsed.success && events.includes(parsed.data.event);
    })
    .map(async ({ input }) => ({
      type: input.event,
      id: `${input.event}:${input.check.token}:${input.time}`,
      output: {
        eventType: input.event,
        occurredAt: input.time,
        description: input.description ?? null,
        checkToken: input.check.token,
        checkUrl: input.check.url ?? null,
        checkAlias: input.check.alias ?? null,
        downtime: input.downtime ?? null,
        ssl: input.ssl ?? null,
        domain: input.domain ?? null
      }
    }))
    .build()
);
