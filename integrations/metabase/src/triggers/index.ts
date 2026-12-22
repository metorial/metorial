import { randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { MetabaseClient } from '../lib/client';
import { spec } from '../spec';

const id = z.number().int().positive();
const httpUrl = z.url({ protocol: /^https?$/ }).refine(value => {
  const url = URL.parse(value);
  return url !== null && !url.username && !url.password;
});
const target = z.object({ instanceUrl: httpUrl, siteUrl: httpUrl });
const registration = target.extend({
  channelId: id,
  endpoint: httpUrl,
  secret: z.string().regex(/^[a-f0-9]{64}$/)
});
const channelId = z.object({ id });
const channel = channelId.extend({
  name: z.string(),
  type: z.literal('channel/http'),
  active: z.boolean(),
  details: z.object({
    url: httpUrl,
    method: z.string(),
    'auth-method': z.string(),
    'auth-info': z.record(z.string(), z.string())
  })
});
const rawData = z.object({
  cols: z.array(z.string()),
  rows: z.array(z.array(z.unknown())).nullable()
});
const output = z.object({
  alertId: id,
  alertCreatorId: id.nullable(),
  alertCreatorName: z.string().nullable(),
  questionId: id,
  questionName: z.string(),
  questionUrl: httpUrl,
  sentAt: z.iso.datetime({ offset: true }),
  results: rawData
});
// https://www.metabase.com/docs/latest/configuring-metabase/webhooks#webhook-payload
const envelope = z.object({ type: z.string() });
const questionAlert = envelope.extend({
  type: z.literal('alert'),
  alert_id: id.nullable(),
  alert_creator_id: output.shape.alertCreatorId,
  alert_creator_name: output.shape.alertCreatorName,
  data: z.object({
    type: z.literal('question'),
    question_id: id,
    question_name: z.string(),
    question_url: httpUrl,
    raw_data: rawData
  }),
  sent_at: output.shape.sentAt
});
const canonicalSiteUrl = (value: unknown) =>
  parseWithServiceError(httpUrl, value, 'Metabase did not return a valid Site URL.').replace(
    /\/+$/,
    ''
  );
const eventId = (event: z.infer<typeof output>) =>
  JSON.stringify([event.alertId, event.questionId, event.sentAt]);
const bearer = (secret: string) => `Bearer ${secret}`;
const inactive = channelId.extend({ active: z.literal(false) });
const configuredChannel = (
  result: z.infer<typeof channel>,
  endpoint: string,
  secret: string
) =>
  result.details.url === endpoint &&
  result.details.method.toLowerCase() === 'post' &&
  result.details['auth-method'] === 'header' &&
  timingSafeStringEqual(bearer(secret), result.details['auth-info'].Authorization);

export const alerts = triggerGroup(spec, {
  key: 'alerts',
  name: 'Question Alerts',
  description: 'Receive Metabase alerts from questions that send to your webhook destination.',
  eventSchema: output
})
  // Automatic webhook routing uses the subscribed instance target.
  .routingMatchers(async () => [])
  .webhook({
    autoRegistration: {
      webhookTargetList: async ({ auth, input }) => {
        if (input.pageToken != null)
          throw createApiServiceError('Invalid Metabase target page token.');
        const client = new MetabaseClient(auth);
        try {
          parseWithServiceError(
            z.array(channelId),
            await client.listWebhookChannels(),
            'Invalid Metabase channel list.'
          );
        } catch (error) {
          if ([403, 404].includes(getUpstreamErrorStatus(error) ?? 0))
            return { targets: [], nextPageToken: null };
          throw error;
        }
        const siteUrl = canonicalSiteUrl(await client.getWebhookSiteUrl());
        return {
          targets: [
            {
              webhookTargetIdentifier: auth.instanceUrl,
              webhookTargetPayload: { instanceUrl: auth.instanceUrl, siteUrl },
              name: 'Metabase Question Alerts',
              metadata: { siteUrl },
              targetOwnership: 'single_user' as const
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const { auth, input } = ctx;
        const saved = parseWithServiceError(
          target,
          input.webhookTargetPayload,
          'Invalid Metabase webhook target.'
        );
        if (
          auth.instanceUrl !== saved.instanceUrl ||
          input.webhookTargetIdentifier !== saved.instanceUrl
        )
          throw createApiServiceError('The Metabase webhook target changed.');
        const client = new MetabaseClient(auth);
        if (canonicalSiteUrl(await client.getWebhookSiteUrl()) !== saved.siteUrl)
          throw createApiServiceError(
            'The Metabase Site URL changed. Discover the target again.'
          );
        const endpoint = parseWithServiceError(
          httpUrl.refine(value => URL.parse(value)?.protocol === 'https:'),
          input.webhookUrl,
          'Use an HTTPS Metabase callback URL without credentials.'
        );
        const name = `Question Alerts (${randomBytes(8).toString('hex')})`;
        const secret = randomBytes(32).toString('hex');
        const created = parseWithServiceError(
          channelId,
          await client.createWebhookChannel(name, endpoint, secret),
          'Metabase did not return the created channel ID.'
        );
        try {
          const actual = parseWithServiceError(
            channel,
            await client.getWebhookChannel(created.id),
            'Metabase returned an invalid webhook channel.'
          );
          if (
            actual.id !== created.id ||
            !actual.active ||
            actual.name !== name ||
            !configuredChannel(actual, endpoint, secret)
          )
            throw createApiServiceError(
              'Metabase did not confirm the requested webhook configuration.'
            );
        } catch (error) {
          try {
            const removed = inactive.safeParse(
              await client.deactivateWebhookChannel(created.id)
            );
            if (!removed.success || removed.data.id !== created.id)
              throw createApiServiceError(
                'Metabase did not confirm removal of the new webhook channel.'
              );
          } catch (cleanupError) {
            ctx.warn({ message: 'metabase_webhook_registration_cleanup_failed' });
            throw cleanupError;
          }
          throw error;
        }
        return {
          webhookRegistrationIdentifier: String(created.id),
          webhookRegistrationPayload: { ...saved, channelId: created.id, endpoint, secret }
        };
      },
      webhookUnregister: async ({ auth, input }) => {
        const saved = parseWithServiceError(
          registration,
          input.webhookRegistrationPayload,
          'Invalid saved Metabase webhook.'
        );
        if (auth.instanceUrl !== saved.instanceUrl)
          throw createApiServiceError('The webhook belongs to another Metabase instance.');
        const client = new MetabaseClient(auth);
        const current = parseWithServiceError(
          channel,
          await client.getWebhookChannel(saved.channelId),
          'Metabase did not return the saved webhook channel.'
        );
        if (
          current.id !== saved.channelId ||
          !configuredChannel(current, saved.endpoint, saved.secret)
        )
          throw createApiServiceError(
            'The Metabase channel no longer matches the saved webhook.'
          );
        if (!current.active) return;
        const removed = inactive.safeParse(
          await client.deactivateWebhookChannel(saved.channelId)
        );
        if (!removed.success || removed.data.id !== saved.channelId)
          throw createApiServiceError(
            'Metabase did not confirm removal of the webhook channel.'
          );
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `metabase_webhook_${reason}`;
        ctx.warn({ message: code });
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST') return reject('method_invalid', 405, { Allow: 'POST' });
      if (
        !timingSafeStringEqual(bearer(saved.data.secret), request.headers.get('authorization'))
      )
        return reject('secret_invalid', 401);
      let raw: unknown;
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(
          await request.arrayBuffer()
        );
        // The channel connection test sends an empty authenticated request.
        if (!text.length) return { events: [], response: { status: 200, body: '' } };
        raw = JSON.parse(text);
      } catch {
        return reject('body_invalid', 400);
      }
      const type = envelope.safeParse(raw);
      if (!type.success) return reject('payload_invalid', 400);
      if (type.data.type !== 'alert') return reject('event_unsupported', 200);
      const alert = questionAlert.safeParse(raw);
      if (!alert.success) return reject('payload_invalid', 400);
      const body = alert.data;
      const questionUrl = new URL(body.data.question_url);
      const siteUrl = new URL(saved.data.siteUrl);
      if (!questionUrl.pathname.endsWith(`/question/${body.data.question_id}`))
        return reject('question_mismatch', 403);
      // Enterprise instances can override the notification link base URL.
      // Authenticate the destination with its own secret, not the public link.
      if (
        questionUrl.origin !== siteUrl.origin ||
        !questionUrl.pathname.startsWith(`${siteUrl.pathname.replace(/\/+$/, '')}/question/`)
      )
        ctx.warn({ message: 'metabase_webhook_alternate_notification_url' });
      if (body.alert_id === null) return { events: [], response: { status: 200, body: '' } };
      const payload = {
        alertId: body.alert_id,
        alertCreatorId: body.alert_creator_id,
        alertCreatorName: body.alert_creator_name,
        questionId: body.data.question_id,
        questionName: body.data.question_name,
        questionUrl: body.data.question_url,
        sentAt: body.sent_at,
        results: body.data.raw_data
      };
      return {
        events: [{ payload, idempotencyKey: eventId(payload), matchers: [] }],
        response: { status: 200, body: '' }
      };
    }
  })
  .build();

export const alertFired = SlateTrigger.create(spec, {
  key: 'alert_fired',
  name: 'Question Alert Fired',
  description: 'A Metabase question alert sent its results to your webhook destination.'
})
  .triggerGroup(alerts)
  .input(output)
  .output(output)
  .eventAttributes(['alertId', 'questionId'])
  .matches(payload => output.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'alert.fired', id: eventId(input), output: input }))
  .build();
