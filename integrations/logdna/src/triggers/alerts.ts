import { randomBytes, randomUUID } from 'node:crypto';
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

const viewId = z
  .string()
  .regex(/^[A-Za-z0-9_-]+$/)
  .max(128);
const userConfigSchema = z.object({
  viewId: viewId.describe(
    'ID of the saved view receiving the webhook alert. Use list_views to find it.'
  )
});
const savedSchema = userConfigSchema.extend({ secret: z.string().regex(/^[a-f0-9]{64}$/) });
const envelope = z.object({
  viewId,
  viewName: z.string().min(1),
  matches: z.string().regex(/^\d+$/),
  query: z.string()
});
const output = z.object({
  viewId,
  viewName: z.string(),
  matches: z.number(),
  query: z.string()
});
const eventSchema = output.extend({ eventId: z.string().min(1) });
const matcher = (viewId: string) => ({ viewId });
export const alerts = triggerGroup(spec, {
  key: 'log_alerts',
  name: 'Log Alerts',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema,
      fullConfigSchema: savedSchema,
      setup: async ctx => {
        const secret = randomBytes(32).toString('hex');
        return {
          partialWebhookRegistrationPayload: { secret },
          webhookSetupDocument: [
            'Choose a saved view and enter its ID here. Finish this setup before saving or testing the URL in Mezmo.',
            'On the view, add a Webhook alert and choose its threshold, evaluation window, and schedule in Mezmo.',
            `Use POST and this URL: ${ctx.input.webhookUrl}`,
            `Add the header \`X-Callback-Secret: ${secret}\` and \`Content-Type: application/json\`. Keep the secret private.`,
            'Use this body, replacing `VIEW_ID` with the same view ID you entered here:',
            '```json\n{"viewId":"VIEW_ID","viewName":"{{ name }}","matches":"{{ matches }}","query":"{{ query }}"}\n```',
            'Validate the template before saving. A provider test notification with matching fields can also emit an event.'
          ].join('\n\n')
        };
      },
      finish: async ctx => ({
        webhookRegistrationPayload: parseWithServiceError(
          savedSchema,
          {
            viewId: ctx.input.userWebhookRegistrationPayload.viewId,
            secret: ctx.input.partialWebhookRegistrationPayload.secret
          },
          'Supply a valid saved view ID and complete webhook setup.'
        )
      })
    },
    process: async ctx => {
      const { request } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `logdna_webhook_${reason}`;
        ctx.warn({ message: code });
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = savedSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_not_allowed', 405, { Allow: 'POST' });
      const secret = request.headers.get('x-callback-secret');
      if (
        !secret ||
        !/^[a-f0-9]{64}$/.test(secret) ||
        !timingSafeStringEqual(saved.data.secret, secret)
      )
        return skip('secret_invalid', 401);
      let body: unknown;
      try {
        const raw = new TextDecoder('utf-8', { fatal: true }).decode(
          await request.arrayBuffer()
        );
        body = JSON.parse(raw);
      } catch {
        return skip('body_invalid', 400);
      }
      const parsed = envelope.safeParse(body);
      if (!parsed.success || !Number.isSafeInteger(Number(parsed.data.matches)))
        return skip('envelope_invalid', 400);
      if (parsed.data.viewId !== saved.data.viewId) return skip('view_mismatch', 403);
      // No documented occurrence ID or time: distinct notifications can have identical bodies.
      const eventId = randomUUID();
      return {
        events: [
          {
            payload: { ...parsed.data, matches: Number(parsed.data.matches), eventId },
            matchers: [matcher(saved.data.viewId)]
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ({ auth }) => {
    const views = await new Client({
      serviceKey: auth.token,
      authType: auth.authType,
      apiEndpoint: auth.apiEndpoint
    }).listViews();
    return [...new Set(views.map(view => view.viewID))].map(matcher);
  })
  .build();

export const logAlertReceived = SlateTrigger.create(spec, {
  key: 'log_alert_received',
  name: 'Log Alert Received',
  description: 'Runs when a saved LogDNA view sends its configured webhook alert.'
})
  .triggerGroup(alerts)
  .input(eventSchema)
  .output(output)
  .eventAttributes(['viewId'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ({ input: { eventId: id, ...output } }) => ({
    type: 'log_alert.received',
    id,
    output
  }))
  .build();
