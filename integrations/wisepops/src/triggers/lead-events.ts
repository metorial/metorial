import { Buffer } from 'node:buffer';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { spec } from '../spec';

const registration = z.object({
  apiKey: z
    .string()
    .trim()
    .min(1)
    .describe('The Wisepops API key of this website. Wisepops signs deliveries with it.')
});
const lead = z.object({
  collected_at: z.string(),
  wisepop_id: z.number(),
  form_session: z.string().nullish(),
  ip: z.string().nullish(),
  country_code: z.string().nullish(),
  fields: z.record(z.string(), z.unknown())
});

const matcher = (apiKey: string) => ({ account: seenEntryKey(apiKey) });

export const leadEvents = triggerGroup(spec, {
  key: 'lead_events',
  name: 'Lead Events',
  eventSchema: lead
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registration,
      fullConfigSchema: registration,
      async setup({ input }) {
        return {
          webhookSetupDocument: [
            '1. In Wisepops, open the webhooks section of the **Email API** settings.',
            `2. Add a webhook with the target URL \`${input.webhookUrl}\` for each form type you want to receive: email, phone, or survey.`,
            '3. Enter the API key of the same website here. Wisepops signs deliveries with it.',
            '4. To stop deliveries, remove the webhooks in Wisepops.'
          ].join('\n\n'),
          partialWebhookRegistrationPayload: {}
        };
      },
      async finish({ input }) {
        if (!input.webhookUrl.startsWith('https://'))
          throw createApiServiceError('Use an HTTPS destination for Wisepops webhooks.');
        return {
          webhookRegistrationPayload: parseWithServiceError(
            registration,
            input.userWebhookRegistrationPayload,
            'Enter the Wisepops API key.'
          )
        };
      }
    },
    async process(ctx) {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number) => {
        ctx.warn(`wisepops_webhook_${reason}`);
        return skipWebhook(`wisepops_webhook_${reason}`, { status, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405);
      const raw = Buffer.from(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: saved.data.apiKey,
          signature: request.headers.get('x-wisepops-signature') ?? '',
          payload: raw,
          digest: 'hex'
        })
      )
        return skip('signature_invalid', 401);
      let body: unknown;
      try {
        body = JSON.parse(raw.toString('utf8'));
      } catch {
        return skip('json_invalid', 400);
      }
      if (!Array.isArray(body)) return skip('body_invalid', 400);
      const events = body.flatMap(item => {
        const parsed = lead.safeParse(item);
        if (!parsed.success) {
          ctx.warn('wisepops_webhook_lead_invalid');
          return [];
        }
        const { form_session, wisepop_id, collected_at, fields } = parsed.data;
        return [
          {
            payload: parsed.data,
            matchers: [matcher(saved.data.apiKey)],
            idempotencyKey: seenEntryKey(
              JSON.stringify([form_session, wisepop_id, collected_at, fields])
            )
          }
        ];
      });
      return { events, response: { status: 200, body: '' } };
    }
  })
  .routingMatchers(async ({ auth }) => [matcher(auth.token)])
  .build();

export const leadCollected = SlateTrigger.create(spec, {
  key: 'lead_collected',
  name: 'Lead Collected',
  description: 'A visitor submitted an email, phone, or survey form in a campaign.'
})
  .triggerGroup(leadEvents)
  .input(lead)
  .output(lead)
  .eventAttributes(['wisepop_id', 'country_code'])
  .matches(payload => lead.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'lead.collected',
    id: seenEntryKey(
      JSON.stringify([input.form_session, input.wisepop_id, input.collected_at, input.fields])
    ),
    output: input
  }))
  .build();
