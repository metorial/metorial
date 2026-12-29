import {
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { AppcuesClient } from '../lib/client';
import { spec } from '../spec';

const signingConfig = z.object({
  accountId: z
    .string()
    .trim()
    .min(1)
    .describe('The Appcues account ID shown in your account settings.'),
  signingSecret: z
    .string()
    .min(1)
    .describe('The secret key configured for the Appcues webhook.')
});
const eventSchema = z
  .object({
    id: z.string().min(1),
    account_id: z.string().min(1),
    user_id: z.string().min(1),
    group_id: z.string().nullish(),
    name: z.string().min(1),
    timestamp: z.number(),
    attributes: z
      .object({
        flowId: z.string().optional(),
        checklistId: z.string().optional(),
        itemId: z.string().optional()
      })
      .passthrough()
  })
  .passthrough();

const events = [
  ['flow_started', 'Classic Web Flow Started', 'flow.started', 'flow_started'],
  ['flow_completed', 'Classic Web Flow Completed', 'flow.completed', 'flow_completed'],
  ['flow_skipped', 'Classic Web Flow Skipped', 'flow.skipped', 'flow_skipped'],
  [
    'flow_button_clicked',
    'Classic Web Flow Button Clicked',
    'flow.button.clicked',
    'step_interacted'
  ],
  [
    'flow_form_submitted',
    'Classic Web Flow Form Submitted',
    'flow.form.submitted',
    'form_submitted'
  ],
  ['checklist_shown', 'Checklist Shown', 'checklist.shown', 'checklist_shown'],
  [
    'checklist_item_completed',
    'Checklist Item Completed',
    'checklist.item.completed',
    'checklist_item_completed'
  ],
  ['checklist_completed', 'Checklist Completed', 'checklist.completed', 'checklist_completed'],
  ['checklist_skipped', 'Checklist Skipped', 'checklist.skipped', 'checklist_skipped'],
  ['nps_score', 'Classic NPS Score Received', 'nps.score', 'nps_score'],
  ['nps_feedback', 'Classic NPS Feedback Received', 'nps.feedback', 'nps_feedback']
] as const;
const matcher = (accountId: string) => ({ accountId: accountId.trim() });
const eventIdentity = (event: z.infer<typeof eventSchema>) => `${event.name}:${event.id}`;
const flowList = z.array(z.object({ id: z.string().min(1) }));
const getSignatureTime = (timestamp: string) => {
  if (/^\d{10}$/.test(timestamp)) return Number(timestamp) * 1000;
  if (/^\d{13}$/.test(timestamp)) return Number(timestamp);
  if (z.iso.datetime({ offset: true }).safeParse(timestamp).success)
    return Date.parse(timestamp);
  return Number.NaN;
};

export const experienceEvents = triggerGroup(spec, {
  key: 'experience_events',
  name: 'Experience Events',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: signingConfig,
      fullConfigSchema: signingConfig,
      setup: async ctx => ({
        webhookSetupDocument: [
          '1. As an Appcues admin, open Settings > Webhooks and prepare a webhook for classic Web Flows, Checklists, or classic NPS.',
          `2. Use \`${ctx.input.webhookUrl}\` as the destination. Select the events and experiences you want to monitor.`,
          '3. Enter the matching Appcues account ID and the secret key that Appcues will use to sign the webhook here.',
          '4. Finish this setup before saving or testing the webhook in Appcues. Deliveries sent before setup is finished are rejected.',
          '5. To receive events from multiple experience types, configure the additional webhooks with the same destination and signing secret.'
        ].join('\n'),
        partialWebhookRegistrationPayload: {}
      }),
      finish: async ctx => ({
        webhookRegistrationPayload: parseWithServiceError(
          signingConfig,
          ctx.input.userWebhookRegistrationPayload,
          'Enter the Appcues account ID and webhook signing secret.'
        )
      })
    },
    process: async ctx => {
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn({ message: 'Appcues webhook delivery ignored', reason });
        return skipWebhook(`appcues_webhook_${reason}`, { status, headers, body: '' });
      };
      const registration = signingConfig.safeParse(ctx.input.webhookRegistrationPayload);
      if (!registration.success) return reject('registration_invalid', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST')
        return reject('method_not_allowed', 405, { Allow: 'POST' });
      const timestamp = request.headers.get('x-apc-timestamp');
      const signature = request.headers.get('x-apc-signature');
      if (!signature || !timestamp) return reject('signature_missing', 401);
      const sentAt = getSignatureTime(timestamp);
      // The documented example header is a base64 HMAC-SHA256 digest, not hex:
      // https://docs.appcues.com/integration-extras/webhooks-management#webhook-security
      if (!/^[A-Za-z0-9+/]{43}=$/.test(signature) || !Number.isFinite(sentAt))
        return reject('signature_invalid', 401);
      if (Math.abs(Date.now() - sentAt) > 300_000) return reject('request_stale', 401);
      const raw = Buffer.from(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: registration.data.signingSecret,
          signature,
          payload: Buffer.concat([Buffer.from(`${timestamp}:`), raw]),
          digest: 'base64'
        })
      )
        return reject('signature_invalid', 401);
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return reject('json_invalid', 400);
      }
      const event = eventSchema.safeParse(body);
      if (!event.success) return reject('envelope_invalid', 400);
      if (event.data.account_id !== registration.data.accountId)
        return reject('account_mismatch', 403);
      if (!events.some(([, , , name]) => event.data.name === `appcues:${name}`)) {
        return reject('event_unsupported', 200);
      }
      return {
        events: [
          {
            payload: event.data,
            matchers: [matcher(event.data.account_id)],
            idempotencyKey: eventIdentity(event.data)
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx => {
    const accountId = parseWithServiceError(
      signingConfig.shape.accountId,
      ctx.config.accountId,
      'Configure the Appcues account ID before enabling event delivery.'
    );
    const account = matcher(accountId);
    // The configured ID is user input. An authenticated, account-scoped read
    // must succeed before it is eligible to receive that account's events.
    const client = new AppcuesClient({
      ...account,
      token: ctx.auth.token,
      region: ctx.config.region
    });
    parseWithServiceError(
      flowList,
      await client.listFlows(),
      'Appcues did not return flows for the configured account.'
    );
    return [account];
  })
  .build();

const outputSchema = z.object({
  eventId: z.string(),
  accountId: z.string(),
  userId: z.string(),
  groupId: z.string().nullable(),
  experienceId: z.string().nullable(),
  itemId: z.string().nullable(),
  timestamp: z.number(),
  payload: eventSchema
});

export const experienceTriggers = events.map(([key, name, type, providerName]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(experienceEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['accountId', 'userId', 'groupId', 'experienceId', 'itemId'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return event.success && event.data.name === `appcues:${providerName}`;
    })
    .map(async ctx => ({
      type,
      id: eventIdentity(ctx.input),
      output: {
        eventId: ctx.input.id,
        accountId: ctx.input.account_id,
        userId: ctx.input.user_id,
        groupId: ctx.input.group_id ?? null,
        experienceId: ctx.input.attributes.flowId ?? ctx.input.attributes.checklistId ?? null,
        itemId: ctx.input.attributes.itemId ?? null,
        timestamp: ctx.input.timestamp,
        payload: ctx.input
      }
    }))
    .build()
);
