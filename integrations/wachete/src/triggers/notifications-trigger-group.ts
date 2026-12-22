import {
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { spec } from '../spec';

const id = z.string().min(1);
const nullableText = z.string().nullish();
const userId = z.string().trim().min(1).toLowerCase();
const registration = z.object({
  userId: userId.describe('Your Wachete User ID from Profile → API.'),
  signingSecret: z.string().min(1).describe('The Wachete webhook secret from Profile → API.')
});
const wireEvent = z.object({
  userId,
  taskId: id,
  alertId: id,
  name: nullableText,
  url: nullableText,
  alertUrl: nullableText,
  current: nullableText,
  previous: nullableText
});
const outputSchema = z.object({
  notificationId: id,
  monitorId: id,
  monitorName: nullableText,
  url: nullableText,
  alertUrl: nullableText,
  current: nullableText,
  previous: nullableText
});
const eventSchema = outputSchema.extend({ kind: z.literal('monitor.alert_triggered') });
const matcher = (userId: string) => ({ userId });

export const notifications = triggerGroup(spec, {
  key: 'notifications',
  name: 'Monitor Notifications',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registration,
      fullConfigSchema: registration,
      setup: async ctx => ({
        webhookSetupDocument: [
          'Use a Wachete connection for the same account that owns the monitors.',
          'In Wachete, open Profile → API and enter your User ID and webhook secret. Finish setup before saving or testing the URL.',
          `For each monitor to watch, open Advanced → Notifications and set Webhook to \`${ctx.input.webhookUrl}\`. Keep other notification channels as they are. If the webhook field is already used, changing it may replace that destination.`,
          'Remove this URL from the monitors when you stop using the trigger. See the [Wachete webhook FAQ](https://www.wachete.com/faq).'
        ].join('\n\n'),
        partialWebhookRegistrationPayload: {}
      }),
      finish: async ctx => ({
        webhookRegistrationPayload: parseWithServiceError(
          registration,
          {
            ...ctx.input.partialWebhookRegistrationPayload,
            ...ctx.input.userWebhookRegistrationPayload
          },
          'Enter your Wachete User ID and webhook secret from Profile → API.'
        )
      })
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (code: string, status: number, body: string) => {
        const reason = `wachete_webhook_${code}`;
        ctx.warn({ reason, message: body });
        return skipWebhook(reason, {
          status,
          body,
          ...(status === 405 && { headers: { Allow: 'POST' } })
        });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500, 'Invalid registration.');
      if (request.method !== 'POST') return reject('method_invalid', 405, 'POST required.');
      const raw = new Uint8Array(await request.arrayBuffer());
      const signature = request.headers.get('x-wachete-signature');
      if (
        !signature ||
        !/^[a-f0-9]{64}$/.test(signature) ||
        !verifyHmacSignature({
          secret: saved.data.signingSecret,
          payload: raw,
          signature,
          algorithm: 'sha256',
          digest: 'hex'
        })
      ) {
        return reject('signature_invalid', 401, 'Invalid webhook signature.');
      }
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return reject('body_invalid', 400, 'Invalid JSON body.');
      }
      const parsed = wireEvent.safeParse(body);
      if (!parsed.success) return reject('payload_invalid', 400, 'Invalid Wachete alert.');
      if (parsed.data.userId !== saved.data.userId)
        return reject('account_mismatch', 403, 'Wrong Wachete account.');
      const alert = parsed.data;
      const payload = {
        kind: 'monitor.alert_triggered' as const,
        notificationId: alert.alertId,
        monitorId: alert.taskId,
        monitorName: alert.name,
        url: alert.url,
        alertUrl: alert.alertUrl,
        current: alert.current,
        previous: alert.previous
      };
      return {
        events: [
          {
            payload,
            idempotencyKey: alert.alertId,
            matchers: [matcher(alert.userId)]
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ({ auth }) => [
    matcher(
      parseWithServiceError(
        userId,
        auth.userId,
        'Reconnect Wachete to enable alerts for your account.'
      )
    )
  ])
  .build();

export const monitorAlertTriggered = SlateTrigger.create(spec, {
  key: 'monitor_alert_triggered',
  name: 'Monitor Alert Triggered',
  description: 'Occurs when a configured Wachete monitor alert is triggered.'
})
  .triggerGroup(notifications)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['monitorId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { kind, ...output } }) => ({
    type: kind,
    id: output.notificationId,
    output
  }))
  .build();
