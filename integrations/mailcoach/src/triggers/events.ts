import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

let domain = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
let registration = z.object({
  domain: domain.describe('Mailcoach team subdomain, without .mailcoach.app.'),
  signingSecret: z
    .string()
    .trim()
    .min(1)
    .describe('Secret from the webhook details in Mailcoach.')
});
let names = {
  SubscribedEvent: ['subscriber_subscribed', 'Subscriber Subscribed', 'subscriber.subscribed'],
  ResubscribedEvent: [
    'subscriber_resubscribed',
    'Subscriber Resubscribed',
    'subscriber.resubscribed'
  ],
  UnconfirmedSubscriberCreatedEvent: [
    'unconfirmed_subscriber_created',
    'Unconfirmed Subscriber Created',
    'subscriber.unconfirmed_created'
  ],
  UnsubscribedEvent: [
    'subscriber_unsubscribed',
    'Subscriber Unsubscribed',
    'subscriber.unsubscribed'
  ],
  CampaignSentEvent: ['campaign_sent', 'Campaign Sent', 'campaign.sent'],
  ContentOpenedEvent: ['campaign_opened', 'Campaign Email Opened', 'campaign.opened'],
  LinkClickedEvent: ['link_clicked', 'Email Link Clicked', 'link.clicked']
} as const;
let eventType = z.enum([
  'SubscribedEvent',
  'ResubscribedEvent',
  'UnconfirmedSubscriberCreatedEvent',
  'UnsubscribedEvent',
  'CampaignSentEvent',
  'ContentOpenedEvent',
  'LinkClickedEvent'
]);
let id = z.guid();
let timestamp = z.iso.datetime({ offset: true });
let subscriber = z.object({
  uuid: id,
  email_list_uuid: id,
  email: z.string().min(1),
  first_name: z.string().nullish(),
  last_name: z.string().nullish(),
  subscribed_at: timestamp.nullish(),
  unsubscribed_at: timestamp.nullish(),
  created_at: timestamp.nullish(),
  updated_at: timestamp.nullish()
});
let campaign = z.object({
  uuid: id,
  email_list_uuid: id,
  name: z.string(),
  sent_at: timestamp
});
let opened = z.object({
  open_uuid: id,
  send_uuid: id,
  model_uuid: id,
  model_type: z.string(),
  subscriber_uuid: id.nullish(),
  subscriber_email: z.string().nullish(),
  opened_at: timestamp
});
let clicked = z.object({
  click_uuid: id,
  send_uuid: id,
  link_uuid: id,
  email_list_uuid: id.nullish(),
  subscriber_uuid: id.nullish(),
  subscriber_email: z.string().nullish(),
  clicked_at: timestamp
});
let output = z.object({
  occurredAt: timestamp,
  subscriberId: id.optional(),
  email: z.string().optional(),
  emailListId: id.optional(),
  firstName: z.string().nullable().optional(),
  lastName: z.string().nullable().optional(),
  campaignId: id.optional(),
  campaignName: z.string().optional(),
  sendId: id.optional(),
  contentId: id.optional(),
  contentType: z.string().optional(),
  linkId: id.optional(),
  openId: id.optional(),
  clickId: id.optional()
});
let event = z.object({
  eventId: z.string(),
  type: eventType,
  details: output,
  teamDomain: domain
});
let eventDetails = event.omit({ teamDomain: true });
let matcher = (domain: string) => ({ domain });
let getTeam = (input: unknown) =>
  parseWithServiceError(domain, input, 'Enter a valid Mailcoach team subdomain.');
let sameId = (one: string | null | undefined, other: string | null | undefined) =>
  Boolean(one && other && one.toLowerCase() === other.toLowerCase());
let ownershipError = () =>
  createApiServiceError(
    'The event resource could not be verified in the connected Mailcoach team.',
    {
      reason: 'mailcoach_webhook_ownership_unverified'
    }
  );

let verifyEventOwnership = async (client: Client, input: z.infer<typeof event>) => {
  let { type, details } = input;
  if (type === 'CampaignSentEvent') {
    if (!details.campaignId) throw ownershipError();
    let resource = z
      .object({ uuid: id, email_list_uuid: id, sent_at: timestamp.nullish() })
      .safeParse(await client.getCampaign(details.campaignId)).data;
    if (
      !resource ||
      !sameId(resource.uuid, details.campaignId) ||
      !sameId(resource.email_list_uuid, details.emailListId) ||
      !resource.sent_at ||
      Date.parse(resource.sent_at) !== Date.parse(details.occurredAt)
    )
      throw ownershipError();
    return;
  }
  if (type === 'ContentOpenedEvent' || type === 'LinkClickedEvent') {
    if (!details.sendId) throw ownershipError();
    let resource = z
      .object({ uuid: id, campaign_uuid: id.nullish(), subscriber_uuid: id.nullish() })
      .safeParse(await client.getSend(details.sendId)).data;
    if (
      !resource ||
      !sameId(resource.uuid, details.sendId) ||
      (type === 'ContentOpenedEvent' && !sameId(resource.campaign_uuid, details.contentId)) ||
      (details.subscriberId && !sameId(resource.subscriber_uuid, details.subscriberId))
    )
      throw ownershipError();
    return;
  }
  if (!details.subscriberId) throw ownershipError();
  let resource = z
    .object({ uuid: id, email_list_uuid: id })
    .safeParse(await client.getSubscriber(details.subscriberId)).data;
  if (
    !resource ||
    !sameId(resource.uuid, details.subscriberId) ||
    !sameId(resource.email_list_uuid, details.emailListId)
  )
    throw ownershipError();
};

// Mailcoach signs PHP's default json_encode form, with top-level keys already
// sorted by the sender. Preserve wire key order (including numeric keys), object/
// array distinctions and numeric tokens. Normalize layout and PHP string escaping.
let normalizePhpJson = (json: string) =>
  json.replace(/"(?:\\.|[^"\\])*"|[\u0020\t\r\n]+/g, token =>
    token.startsWith('"')
      ? JSON.stringify(JSON.parse(token)).replace(/[/\u0080-\uFFFF]/g, character =>
          character === '/'
            ? '\\/'
            : `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`
        )
      : ''
  );

let normalizeEvent = (
  type: z.infer<typeof eventType>,
  body: unknown
): z.infer<typeof eventDetails> | null => {
  if (type === 'CampaignSentEvent') {
    let data = campaign.safeParse(body).data;
    return data
      ? {
          type,
          eventId: `${type}:${data.uuid}:${data.sent_at}`,
          details: {
            occurredAt: data.sent_at,
            campaignId: data.uuid,
            campaignName: data.name,
            emailListId: data.email_list_uuid
          }
        }
      : null;
  }
  if (type === 'ContentOpenedEvent') {
    let data = opened.safeParse(body).data;
    return data
      ? {
          type,
          eventId: `${type}:${data.open_uuid}`,
          details: {
            occurredAt: data.opened_at,
            openId: data.open_uuid,
            sendId: data.send_uuid,
            contentId: data.model_uuid,
            contentType: data.model_type,
            subscriberId: data.subscriber_uuid ?? undefined,
            email: data.subscriber_email ?? undefined
          }
        }
      : null;
  }
  if (type === 'LinkClickedEvent') {
    let data = clicked.safeParse(body).data;
    return data
      ? {
          type,
          eventId: `${type}:${data.click_uuid}`,
          details: {
            occurredAt: data.clicked_at,
            clickId: data.click_uuid,
            sendId: data.send_uuid,
            linkId: data.link_uuid,
            emailListId: data.email_list_uuid ?? undefined,
            subscriberId: data.subscriber_uuid ?? undefined,
            email: data.subscriber_email ?? undefined
          }
        }
      : null;
  }
  let data = subscriber.safeParse(body).data;
  if (!data) return null;
  let time =
    type === 'UnconfirmedSubscriberCreatedEvent'
      ? data.created_at
      : type === 'UnsubscribedEvent'
        ? data.unsubscribed_at
        : type === 'ResubscribedEvent'
          ? data.updated_at
          : data.subscribed_at;
  if (!time) return null;
  return {
    type,
    eventId: `${type}:${data.uuid}:${time}`,
    details: {
      occurredAt: time,
      emailListId: data.email_list_uuid,
      subscriberId: data.uuid,
      email: data.email,
      firstName: data.first_name ?? null,
      lastName: data.last_name ?? null
    }
  };
};

export let mailcoachEvents = triggerGroup(spec, {
  key: 'mailcoach_events',
  name: 'Mailcoach Events',
  description:
    'Receives subscription state, campaign sends, campaign opens, and link clicks from your Mailcoach team.',
  eventSchema: event
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registration,
      fullConfigSchema: registration,
      setup: async ctx => ({
        webhookSetupDocument: [
          '1. In your Mailcoach team’s **Settings → Webhooks**, click **Create webhook** and enter this HTTPS URL:',
          '',
          `\`${ctx.input.webhookUrl}\``,
          '',
          '2. From the webhook details, copy the endpoint secret. Enter it here with the same team subdomain as your connection. The connection must use a Mailcoach token with **All API endpoints** access.',
          '3. The receiver rejects requests until setup is complete. Finish setup before testing. In Mailcoach, clear **Use for all events** and select the supported subscriber, campaign sent, open, and click events you want.'
        ].join('\n'),
        partialWebhookRegistrationPayload: {}
      }),
      finish: async ctx => ({
        webhookRegistrationPayload: parseWithServiceError(
          registration,
          ctx.input.userWebhookRegistrationPayload,
          'Enter your Mailcoach subdomain (without .mailcoach.app) and the webhook endpoint secret.'
        )
      })
    },
    process: async ctx => {
      let reject = (reason: string, status: number, body: string) => {
        ctx.warn({ message: 'Mailcoach webhook skipped', reason });
        return skipWebhook(`mailcoach_webhook_${reason}`, {
          status,
          body,
          ...(status === 405 && { headers: { Allow: 'POST' } })
        });
      };
      let { request, webhookRegistrationPayload } = ctx.input;
      let saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500, 'Invalid webhook setup.');
      if (request.method !== 'POST') return reject('method_invalid', 405, 'Use POST.');
      let signature = request.headers.get('signature');
      if (!signature || !/^[a-f0-9]{64}$/.test(signature))
        return reject('signature_invalid', 401, 'Invalid signature header.');

      let raw = new Uint8Array(await request.arrayBuffer());
      let text: string;
      let body: unknown;
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
        body = JSON.parse(text);
      } catch {
        return reject('json_invalid', 400, 'Invalid JSON body.');
      }
      let verify = (payload: string | Uint8Array) =>
        verifyHmacSignature({
          secret: saved.data.signingSecret,
          payload,
          digest: 'hex',
          signature
        });
      if (!verify(raw) && !verify(normalizePhpJson(text)))
        return reject('signature_invalid', 401, 'Invalid signature.');

      let envelope = z.object({ event: z.string().min(1) }).safeParse(body);
      if (!envelope.success)
        return reject('envelope_invalid', 400, 'Invalid Mailcoach event.');
      let type = eventType.safeParse(envelope.data.event);
      if (!type.success) return reject('event_unsupported', 200, '');
      let payload = normalizeEvent(type.data, body);
      if (!payload)
        return reject('envelope_invalid', 400, 'Invalid or untimestamped event details.');
      // The protocol signs no delivery timestamp. Use signed event time, with
      // room for the documented retries (~3h) and queue delays within one day.
      let age = Date.now() - Date.parse(payload.details.occurredAt);
      if (age < -300_000 || age > 86_400_000)
        return reject(
          'timestamp_stale',
          401,
          'Event timestamp is outside the delivery window.'
        );
      // Mailcoach signs no team claim. The saved domain routes to candidate
      // connections, and each verifies the resource under its own token.
      return {
        events: [
          {
            payload: { ...payload, teamDomain: saved.data.domain },
            matchers: [matcher(saved.data.domain)],
            idempotencyKey: payload.eventId
          }
        ],
        response: { status: 204 }
      };
    }
  })
  .routingMatchers(async ({ auth, config }) => {
    let team = getTeam(config.domain);
    // Prove read access on the actual team. Send-only tokens cannot list email
    // lists; an empty first page is valid and does not depend on team contents.
    parseWithServiceError(
      z.object({ data: z.array(z.object({ uuid: id })) }),
      await new Client({ token: auth.token, domain: team }).listEmailLists({ page: 1 }),
      'Mailcoach did not confirm read access for this team. Connect with an All API endpoints token.'
    );
    return [matcher(team)];
  })
  .build();

export let mailcoachTriggers = eventType.options.map(type =>
  SlateTrigger.create(spec, { key: names[type][0], name: names[type][1] })
    .triggerGroup(mailcoachEvents)
    .input(event.extend({ type: z.literal(type) }))
    .output(output)
    .eventAttributes(['subscriberId', 'emailListId', 'campaignId', 'sendId', 'linkId'])
    .matches(payload => event.safeParse(payload).data?.type === type)
    .map(async ({ auth, config, input }) => {
      let team = getTeam(config.domain);
      if (team !== input.teamDomain) throw ownershipError();
      await verifyEventOwnership(new Client({ token: auth.token, domain: team }), input);
      return { type: names[type][2], id: input.eventId, output: input.details };
    })
    .build()
);
