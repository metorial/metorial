import { randomUUID } from 'node:crypto';
import {
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { MezmoClient } from '../lib/client';
import { spec } from '../spec';

const viewId = z
  .string()
  .regex(/^[A-Za-z0-9_-]+$/)
  .max(128);
const registration = z.object({
  viewId: viewId.describe('ID of the Mezmo Log Analysis view sending the alert.'),
  secret: z
    .string()
    .regex(/^[a-fA-F0-9]{64}$/)
    .describe('A new random 64-character hexadecimal secret used only for this webhook.')
});
const envelope = z.object({ kind: z.string().min(1), viewId });
const incoming = envelope.extend({
  kind: z.literal('view.alerted'),
  viewName: z.string().min(1),
  matches: z
    .string()
    .regex(/^[0-9]+$/)
    .transform(Number)
    .pipe(z.number().int().positive()),
  url: z.url({ protocol: /^https$/ })
});
const summary = z.object({
  viewId,
  viewName: z.string().min(1),
  matches: z.number().int().positive(),
  url: z.url()
});
const event = summary.extend({ kind: z.literal('view.alerted'), receiptId: z.uuid() });
const matcher = (id: string) => ({ viewId: id });

// https://docs.mezmo.com/docs/webhook-alert-integration
export const viewAlerts = triggerGroup(spec, {
  key: 'view_alerts',
  name: 'View Alerts',
  description: 'Receive Mezmo Log Analysis alerts when logs are present in a configured view.',
  eventSchema: event
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registration,
      fullConfigSchema: registration,
      setup: async ctx => ({
        partialWebhookRegistrationPayload: {},
        webhookSetupDocument: [
          'Find the Log Analysis view ID with `list_views`. Submit it and a new random',
          '64-character hexadecimal secret here. Complete this setup before saving or testing the URL.',
          '',
          'In that Mezmo Log Analysis view, add a presence alert with the threshold and',
          'timing you want. Choose **Webhook**, set the method to `POST`, and enter:',
          '',
          `\`${ctx.input.webhookUrl}\``,
          '',
          'Set `Content-Type` to `application/json` and `Authorization` to',
          '`Bearer <the same secret>` in the webhook headers. Set the JSON body to:',
          '',
          '```json',
          '{',
          '  "kind": "view.alerted",',
          '  "viewId": "<replace with the same view ID>",',
          '  "viewName": "{{ name }}",',
          '  "matches": "{{ matches }}",',
          '  "url": "{{ url }}"',
          '}',
          '```',
          '',
          'When disabling delivery, remove this webhook from that Mezmo view.'
        ].join('\n')
      }),
      finish: async ctx => ({
        webhookRegistrationPayload: parseWithServiceError(
          registration,
          ctx.input.userWebhookRegistrationPayload,
          'Enter a Mezmo view ID and a new 64-character hexadecimal webhook secret.'
        )
      })
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `mezmo_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, body: '', headers });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('invalid_registration', 500);
      if (request.method !== 'POST')
        return reject('method_not_allowed', 405, { Allow: 'POST' });
      const header = request.headers.get('authorization');
      if (
        !header ||
        !/^Bearer [a-fA-F0-9]{64}$/.test(header) ||
        !timingSafeStringEqual(header, `Bearer ${saved.data.secret}`)
      )
        return reject('token_invalid', 401);
      let raw: unknown;
      try {
        raw = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return reject('invalid_json', 400);
      }
      const body = envelope.safeParse(raw);
      if (!body.success) return reject('invalid_envelope', 400);
      if (body.data.viewId !== saved.data.viewId) return reject('view_mismatch', 403);
      if (body.data.kind !== 'view.alerted') return reject('unsupported_event', 200);
      const parsed = incoming.safeParse(raw);
      if (!parsed.success) return reject('invalid_event', 400);
      // The template does not identify an alert occurrence; identical bodies can be distinct alerts.
      const payload = { ...parsed.data, receiptId: randomUUID() };
      return {
        events: [{ payload, matchers: [matcher(payload.viewId)] }],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx => {
    const views = await new MezmoClient(ctx.auth).listViews();
    return [...new Set(views.map(view => view.viewID))].map(matcher);
  })
  .build();

export const viewAlerted = SlateTrigger.create(spec, {
  key: 'view_alerted',
  name: 'View Alerted',
  description: 'Runs when a Mezmo presence alert finds matching lines in its view.'
})
  .triggerGroup(viewAlerts)
  .input(event)
  .output(summary)
  .eventAttributes(['viewId'])
  .matches(value => event.safeParse(value).success)
  .map(async ({ input: { kind, receiptId, ...rest } }) => ({
    type: kind,
    id: receiptId,
    output: rest
  }))
  .build();
