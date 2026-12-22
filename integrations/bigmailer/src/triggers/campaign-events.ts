import { createHash } from 'node:crypto';
import {
  assertNewPageToken,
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

let eventType = z.enum(['bounce', 'click', 'complaint', 'open', 'unsubscribe']);
let eventNames: Record<z.infer<typeof eventType>, string> = {
  bounce: 'Campaign Email Bounced',
  click: 'Campaign Link Clicked',
  complaint: 'Campaign Email Complaint',
  open: 'Campaign Email Opened',
  unsubscribe: 'Campaign Contact Unsubscribed'
};
let id = z.guid();
let registration = z.object({
  brandId: id.describe('ID of the brand to receive events for.'),
  signingSecret: z
    .string()
    .trim()
    .min(1)
    .describe('Endpoint secret from Account → API → Webhooks.')
});
let envelope = z.object({ type: z.string().min(1), brand_id: id }).loose();
let details = z.object({
  date: z.number().int().min(0).max(8_640_000_000_000),
  campaign_id: id,
  contact_id: id,
  email: z.string().min(1)
});
let detailsByType = {
  bounce: details.extend({ type: z.enum(['hard', 'soft']) }),
  click: details.extend({ link_id: id, url: z.string().min(1) }),
  complaint: details,
  open: details,
  // The documented JSON example uses a boolean; the field table also describes string values.
  unsubscribe: details.extend({
    unsubscribe_all: z.union([z.boolean(), z.enum(['true', 'false'])]),
    unsubscribe_ids: z.array(id)
  })
};
let output = z.object({
  brandId: id,
  contactId: id,
  campaignId: id,
  email: z.string(),
  occurredAt: z.string(),
  bounceKind: z.enum(['hard', 'soft']).optional(),
  linkId: id.optional(),
  url: z.string().optional(),
  unsubscribeAll: z.boolean().optional(),
  unsubscribeIds: z.array(id).optional()
});
let event = z.object({ eventId: z.string(), type: eventType, details: output });
let brandPage = z.object({
  data: z.array(z.object({ id })),
  has_more: z.boolean(),
  cursor: z.string().nullish()
});
let matcher = (brandId: string) => ({ brandId: brandId.toLowerCase() });

export let campaignEvents = triggerGroup(spec, {
  key: 'campaign_events',
  name: 'Campaign Engagement Events',
  description: 'Receives engagement and delivery updates for a BigMailer brand.',
  eventSchema: event
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registration,
      fullConfigSchema: registration,
      setup: async ctx => ({
        webhookSetupDocument: [
          '1. Use List Brands to find the ID of the BigMailer brand whose events you want to receive.',
          '2. As an Account Administrator or Account Manager, open **Account → API → Webhooks**. Add the endpoint below and select the events you want to receive.',
          '',
          `\`${ctx.input.webhookUrl}\``,
          '',
          '3. Open the endpoint settings, click **show** to reveal its secret, and enter the secret and brand ID here. Only this brand’s events will be accepted. The receiver rejects requests until setup is complete; finish this setup before testing.'
        ].join('\n'),
        partialWebhookRegistrationPayload: {}
      }),
      finish: async ctx => ({
        webhookRegistrationPayload: parseWithServiceError(
          registration,
          ctx.input.userWebhookRegistrationPayload,
          'Enter a valid BigMailer brand UUID and the endpoint signing secret.'
        )
      })
    },
    process: async ctx => {
      let reject = (reason: string, status: number, body: string) => {
        ctx.warn({ message: 'BigMailer webhook skipped', reason });
        return skipWebhook(`bigmailer_webhook_${reason}`, {
          status,
          body,
          ...(status === 405 && { headers: { Allow: 'POST' } })
        });
      };
      let { request, webhookRegistrationPayload } = ctx.input;
      let saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500, 'Invalid webhook setup.');
      if (request.method !== 'POST') return reject('method_invalid', 405, 'Use POST.');

      let parts = (request.headers.get('x-bigmailer-signature') ?? '')
        .split(',')
        .map(part => part.trim());
      let timestamps = parts.filter(part => part.startsWith('t='));
      let time = timestamps[0]?.match(/^t=([0-9]{1,12})$/)?.[1];
      let signatures = parts.flatMap(part => {
        let value = /^v1=([a-f0-9]{64})$/i.exec(part)?.[1];
        return value && part.startsWith('v1=') ? [value.toLowerCase()] : [];
      });
      if (timestamps.length !== 1 || !time || !signatures.length)
        return reject('signature_invalid', 401, 'Invalid signature header.');
      // BigMailer lets receivers choose tolerance and documents retries for five days.
      let age = Date.now() / 1000 - Number(time);
      if (age < -300 || age > 5 * 86400 + 300)
        return reject(
          'timestamp_stale',
          401,
          'Signature timestamp is outside the retry window.'
        );
      let raw = Buffer.from(await request.arrayBuffer());
      let signed = Buffer.concat([Buffer.from(`${time}.`), raw]);
      if (
        !signatures.some(signature =>
          verifyHmacSignature({
            secret: saved.data.signingSecret,
            payload: signed,
            digest: 'hex',
            signature
          })
        )
      )
        return reject('signature_invalid', 401, 'Invalid signature.');

      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return reject('json_invalid', 400, 'Invalid JSON body.');
      }
      let parsed = envelope.safeParse(body);
      if (!parsed.success) return reject('envelope_invalid', 400, 'Invalid BigMailer event.');
      let brandId = parsed.data.brand_id.toLowerCase();
      if (brandId !== saved.data.brandId.toLowerCase())
        return reject(
          'identity_mismatch',
          403,
          'The signed event belongs to a different brand.'
        );
      let type = eventType.safeParse(parsed.data.type);
      if (!type.success) return reject('event_unsupported', 200, '');
      let fields = detailsByType[type.data].safeParse(parsed.data[type.data]);
      if (!fields.success)
        return reject('envelope_invalid', 400, 'Invalid campaign event details.');
      let data: z.infer<typeof details> & {
        type?: 'hard' | 'soft';
        link_id?: string;
        url?: string;
        unsubscribe_all?: boolean | 'true' | 'false';
        unsubscribe_ids?: string[];
      } = fields.data;
      let { type: bounceKind, link_id: linkId, url } = data;
      let unsubscribeAll =
        data.unsubscribe_all === undefined
          ? undefined
          : data.unsubscribe_all === true || data.unsubscribe_all === 'true';
      let unsubscribeIds = data.unsubscribe_ids && [...data.unsubscribe_ids].sort();
      // No delivery ID is documented. Retries map to the same event, even if signed again.
      let eventId = createHash('sha256')
        .update(
          JSON.stringify([
            type.data,
            brandId,
            data.campaign_id,
            data.contact_id,
            data.date,
            bounceKind,
            linkId,
            unsubscribeAll,
            unsubscribeIds
          ])
        )
        .digest('hex');
      return {
        response: { status: 204 },
        events: [
          {
            idempotencyKey: eventId,
            matchers: [matcher(brandId)],
            payload: {
              eventId,
              type: type.data,
              details: {
                brandId,
                contactId: data.contact_id,
                campaignId: data.campaign_id,
                email: data.email,
                occurredAt: new Date(data.date * 1000).toISOString(),
                bounceKind,
                linkId,
                url,
                unsubscribeAll,
                unsubscribeIds
              }
            }
          }
        ]
      };
    }
  })
  .routingMatchers(async ctx => {
    let client = new Client(ctx.auth.token);
    let ids = new Set<string>();
    let cursors = new Set<string>();
    let cursor: string | undefined;
    for (let pageNumber = 0; pageNumber < 100; pageNumber++) {
      let page = parseWithServiceError(
        brandPage,
        await client.listBrands({ limit: 100, cursor }),
        'BigMailer returned an invalid page of brands.'
      );
      for (let brand of page.data) ids.add(brand.id.toLowerCase());
      if (!page.has_more) return [...ids].map(matcher);
      cursor = parseWithServiceError(
        z.string().min(1),
        page.cursor,
        'BigMailer did not return the next brand cursor.'
      );
      assertNewPageToken(cursors, cursor, () =>
        createApiServiceError('BigMailer repeated a brand cursor.')
      );
    }
    throw createApiServiceError('BigMailer returned more than 100 pages of brands.');
  })
  .build();

export let campaignEventTriggers = eventType.options.map(type =>
  SlateTrigger.create(spec, { key: `campaign_${type}`, name: eventNames[type] })
    .triggerGroup(campaignEvents)
    .input(event)
    .output(output)
    .eventAttributes(['brandId', 'contactId', 'campaignId', 'linkId'])
    .matches(payload => event.safeParse(payload).data?.type === type)
    .map(async ({ input }) => ({
      type: `campaign.${type}`,
      id: input.eventId,
      output: input.details
    }))
    .build()
);
