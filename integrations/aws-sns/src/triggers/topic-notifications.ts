import { verify, X509Certificate } from 'node:crypto';
import {
  assertNewPageToken,
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { SnsClient } from '../lib/client';
import { spec } from '../spec';

const regionSchema = z.string().regex(/^[a-z]{2}(?:-[a-z]+)+-\d+$/);
const topicArnSchema = z
  .string()
  .regex(/^arn:aws:sns:[a-z]{2}(?:-[a-z]+)+-\d+:\d{12}:[A-Za-z0-9_-]{1,256}$/);
const topicConfig = z.object({
  topicArn: topicArnSchema.describe('ARN of the standard SNS topic sending notifications.')
});
const eventSchema = z.object({
  topicArn: topicArnSchema,
  messageId: z.uuid(),
  message: z.string(),
  subject: z.string().optional(),
  publishedAt: z.iso.datetime()
});
const commonEnvelope = z.object({
  TopicArn: topicArnSchema,
  MessageId: z.uuid(),
  Message: z.string(),
  Timestamp: z.iso.datetime(),
  SignatureVersion: z.enum(['1', '2']),
  Signature: z
    .string()
    .min(1)
    .max(2048)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/),
  SigningCertURL: z.string().max(512)
});
const envelopeSchema = z.discriminatedUnion('Type', [
  commonEnvelope.extend({ Type: z.literal('Notification'), Subject: z.string().optional() }),
  commonEnvelope.extend({
    Type: z.enum(['SubscriptionConfirmation', 'UnsubscribeConfirmation']),
    SubscribeURL: z.string().max(4096),
    Token: z.string().min(1).max(2048)
  })
]);

const topicMatcher = (topicArn: string) => ({ topicArn });
const eventId = (event: z.infer<typeof eventSchema>) => `${event.topicArn}:${event.messageId}`;
const regionOf = (topicArn: string) => topicArn.split(':')[3];
const originOf = (topicArn: string) => `https://sns.${regionOf(topicArn)}.amazonaws.com`;
const pinnedUrl = (value: string, origin: string) => {
  try {
    const url = new URL(value);
    if (url.origin === origin && !url.username && !url.password && !url.hash) return url;
  } catch {
    // Not an HTTPS SNS URL.
  }
};

const signingString = (event: z.infer<typeof envelopeSchema>) => {
  // https://docs.aws.amazon.com/sns/latest/dg/sns-verify-signature-of-message-verify-message-signature.html
  const content =
    event.Type === 'Notification'
      ? event.Subject === undefined
        ? ''
        : `Subject\n${event.Subject}\n`
      : `SubscribeURL\n${event.SubscribeURL}\n`;
  const token = event.Type === 'Notification' ? '' : `Token\n${event.Token}\n`;
  return `Message\n${event.Message}\nMessageId\n${event.MessageId}\n${content}Timestamp\n${event.Timestamp}\n${token}TopicArn\n${event.TopicArn}\nType\n${event.Type}\n`;
};

const fetchSns = (url: URL) =>
  fetch(url, { redirect: 'error', signal: AbortSignal.timeout(4_000) });

export const topicNotifications = triggerGroup(spec, {
  key: 'topic_notifications',
  name: 'SNS Topic Notifications',
  description: 'Watch published messages on standard Amazon SNS topics.',
  eventSchema
})
  .webhook({
    // SNS sends its challenge during Subscribe, before an automatic callback is active.
    // ReturnSubscriptionArn yields an ARN, not a confirmation token or a confirmed subscription.
    // https://docs.aws.amazon.com/sns/latest/api/API_Subscribe.html
    // https://docs.aws.amazon.com/sns/latest/dg/SendMessageToHttp.prepare.html
    manualRegistration: {
      userConfigSchema: topicConfig,
      fullConfigSchema: topicConfig,
      setup: async ctx => ({
        partialWebhookRegistrationPayload: {},
        webhookSetupDocument:
          '1. Save and activate this setup with one standard SNS topic ARN before subscribing. Only one registration applies to each connection, and an endpoint pending setup cannot receive the confirmation.\n' +
          `2. In Amazon SNS, create an HTTPS subscription to ${ctx.input.webhookUrl}. Leave raw message delivery disabled. The endpoint confirms the subscription after verifying the SNS signature.\n` +
          '3. Check that the subscription is confirmed. Delete the SNS subscription when you no longer want notifications.'
      }),
      finish: async ctx => ({
        webhookRegistrationPayload: parseWithServiceError(
          topicConfig,
          ctx.input.userWebhookRegistrationPayload,
          'Enter a valid standard SNS topic ARN.'
        )
      })
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `aws_sns_webhook_${reason}`;
        ctx.warn({ reason: code, message: 'Ignored an Amazon SNS delivery.' });
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = topicConfig.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_not_allowed', 405, { Allow: 'POST' });
      let raw: unknown;
      try {
        raw = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return skip('body_invalid', 400);
      }
      const parsed = envelopeSchema.safeParse(raw);
      if (!parsed.success) return skip('envelope_invalid', 400);
      const event = parsed.data;
      if (event.TopicArn !== saved.data.topicArn) return skip('topic_mismatch', 403);
      const age = Date.now() - Date.parse(event.Timestamp);
      if (age < -300_000 || age > 24 * 60 * 60_000)
        return skip('timestamp_outside_window', 401);
      const origin = originOf(event.TopicArn);
      const certUrl = pinnedUrl(event.SigningCertURL, origin);
      if (
        !certUrl ||
        certUrl.search ||
        !/^\/SimpleNotificationService-[a-f0-9]+\.pem$/.test(certUrl.pathname)
      )
        return skip('certificate_url_invalid', 401);
      let certificate: X509Certificate;
      try {
        // Trust only the certificate authenticated by TLS from the exact SNS regional origin.
        // Never follow redirects or use public keys supplied inline by the sender.
        const response = await fetchSns(certUrl);
        if (response.status === 404) return skip('certificate_missing', 401);
        if (!response.ok) return { events: [], response: { status: 503, body: '' } };
        certificate = new X509Certificate(await response.text());
      } catch {
        return { events: [], response: { status: 503, body: '' } };
      }
      try {
        if (
          Date.now() < Date.parse(certificate.validFrom) ||
          Date.now() > Date.parse(certificate.validTo) ||
          !verify(
            event.SignatureVersion === '2' ? 'RSA-SHA256' : 'RSA-SHA1',
            Buffer.from(signingString(event)),
            certificate.publicKey,
            Buffer.from(event.Signature, 'base64')
          )
        )
          return skip('signature_invalid', 401);
      } catch {
        return skip('signature_invalid', 401);
      }

      if (event.Type === 'SubscriptionConfirmation') {
        // The confirmation request is asynchronous, after this manual registration is active.
        const url = pinnedUrl(event.SubscribeURL, origin);
        const params = url?.searchParams;
        if (
          !url ||
          url.pathname !== '/' ||
          params?.size !== 3 ||
          params.get('Action') !== 'ConfirmSubscription' ||
          params.get('TopicArn') !== event.TopicArn ||
          params.get('Token') !== event.Token
        )
          return skip('confirmation_url_invalid', 400);
        try {
          const response = await fetchSns(url);
          if (response.status === 429 || response.status >= 500)
            return { events: [], response: { status: 503, body: '' } };
          if (!response.ok) return skip('confirmation_rejected', 400);
        } catch {
          return { events: [], response: { status: 503, body: '' } };
        }
      }
      if (event.Type !== 'Notification')
        return { events: [], response: { status: 200, body: '' } };
      const payload = {
        topicArn: event.TopicArn,
        messageId: event.MessageId,
        message: event.Message,
        subject: event.Subject,
        publishedAt: event.Timestamp
      };
      return {
        events: [
          {
            payload,
            idempotencyKey: eventId(payload),
            matchers: [topicMatcher(payload.topicArn)]
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx => {
    const region = parseWithServiceError(
      regionSchema,
      ctx.config.region,
      'Choose a valid AWS region.'
    );
    const client = new SnsClient({ ...ctx.auth, region });
    const topics = new Set<string>();
    const tokens = new Set<string>();
    let token: string | undefined;
    for (let page = 0; page < 10; page++) {
      const result = await client.listTopics(token);
      for (const arn of result.topicArns) {
        if (topicArnSchema.safeParse(arn).success && regionOf(arn) === region) topics.add(arn);
      }
      token = result.nextToken;
      if (!token) return [...topics].map(topicMatcher);
      assertNewPageToken(tokens, token, () =>
        createApiServiceError('SNS repeated a topic list page token.')
      );
    }
    throw createApiServiceError('SNS topic discovery exceeded 1,000 topics.');
  })
  .build();

export const topicMessagePublished = SlateTrigger.create(spec, {
  key: 'topic_message_published',
  name: 'SNS Topic Message Published',
  description: 'Triggers for a new message delivered by a standard Amazon SNS topic.'
})
  .triggerGroup(topicNotifications)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['topicArn', 'messageId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ctx => {
    const region = parseWithServiceError(
      regionSchema,
      ctx.config.region,
      'Choose a valid AWS region.'
    );
    if (regionOf(ctx.input.topicArn) !== region)
      throw createApiServiceError('The SNS topic is not in the connected AWS region.');
    const attributes = await new SnsClient({ ...ctx.auth, region }).getTopicAttributes(
      ctx.input.topicArn
    );
    if (attributes.TopicArn !== ctx.input.topicArn)
      throw createApiServiceError('SNS could not verify access to the topic.');
    return { type: 'topic.message_published', id: eventId(ctx.input), output: ctx.input };
  })
  .build();
