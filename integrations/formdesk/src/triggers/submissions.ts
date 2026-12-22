import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { FormdeskClient } from '../lib/client';
import { spec } from '../spec';

const domain = z.string().trim().min(1).toLowerCase();
const providerId = z.string().regex(/^[1-9]\d*$/);
const formName = z.string().trim().min(1);
const registration = z.object({
  domain: domain.describe('The account folder name used to connect to Formdesk.'),
  formId: providerId.describe('The numeric form ID returned by List Forms.'),
  formName: formName.describe('The Formdesk form name returned by List Forms.'),
  secret: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .describe('A randomly generated 32-byte secret encoded as 64 lowercase hex characters.')
});
const outputSchema = z.object({
  domain,
  formId: providerId,
  formName,
  resultId: providerId
});
const type = 'form.submitted';
const eventSchema = outputSchema.extend({ type: z.literal(type) });
const eventId = (value: z.infer<typeof outputSchema>) =>
  JSON.stringify([value.domain, value.formId, value.resultId]);
const source = (account: string, id: string, name: string) => ({
  domain: domain.parse(account),
  formId: id,
  formName: name
});

export const submissions = triggerGroup(spec, {
  key: 'submissions',
  name: 'Form Submissions',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registration,
      fullConfigSchema: registration,
      async setup({ input }) {
        return {
          webhookSetupDocument: [
            '1. Use **List Forms** to find the form’s numeric ID and name. Generate a random secret of 32 bytes encoded as lowercase hex. Enter the account folder, form ID, name and secret here and complete setup **before saving or testing** the webhook in Formdesk.',
            '2. In Formdesk, edit that form, open **Settings → Webhooks → New webhook**, choose **HTTP POST – Form Data**, and use this destination URL:',
            `   \`${input.webhookUrl}\``,
            '3. Set the custom request header `X-Formdesk-Webhook-Secret` to your secret. Leave other authentication off.',
            '4. In **Data**, map `domain` to `[_fd_Domain]`, `formName` to `[_fd_Form]`, and `resultId` to `[_fd_id]`. Do not send file data. Save the webhook.',
            '5. To stop deliveries, remove or disable this webhook in the form settings.'
          ].join('\n\n'),
          partialWebhookRegistrationPayload: {}
        };
      },
      async finish({ input }) {
        const saved = parseWithServiceError(
          registration,
          {
            ...input.partialWebhookRegistrationPayload,
            ...input.userWebhookRegistrationPayload
          },
          'Enter the Formdesk account folder, numeric form ID, form name, and a 64-character lowercase hex secret.'
        );
        if (!input.webhookUrl.startsWith('https://'))
          throw createApiServiceError('Use an HTTPS destination for Formdesk webhooks.');
        return { webhookRegistrationPayload: saved };
      }
    },
    async process(ctx) {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `formdesk_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      if (
        !timingSafeStringEqual(
          saved.data.secret,
          request.headers.get('x-formdesk-webhook-secret')
        )
      )
        return skip('secret_invalid', 401);

      const contentType = request.headers
        .get('content-type')
        ?.split(';')[0]
        ?.trim()
        .toLowerCase();
      if (
        contentType !== 'application/x-www-form-urlencoded' &&
        contentType !== 'multipart/form-data'
      )
        return skip('content_type_invalid', 400);
      let form: FormData;
      try {
        form = await request.formData();
      } catch {
        return skip('body_invalid', 400);
      }
      const domains = form.getAll('domain');
      const receivedDomain = domain.safeParse(domains.length === 1 ? domains[0] : undefined);
      if (!receivedDomain.success) return skip('domain_invalid', 400);
      if (receivedDomain.data !== saved.data.domain) return skip('account_mismatch', 403);
      const names = form.getAll('formName');
      const ids = form.getAll('resultId');
      const parsed = z.object({ formName, resultId: providerId }).safeParse({
        formName: names.length === 1 ? names[0] : undefined,
        resultId: ids.length === 1 ? ids[0] : undefined
      });
      if (!parsed.success) return skip('result_invalid', 400);
      if (parsed.data.formName !== saved.data.formName) return skip('form_mismatch', 403);
      const matcher = source(receivedDomain.data, saved.data.formId, parsed.data.formName);
      const payload = { ...matcher, resultId: parsed.data.resultId, type };
      return {
        events: [{ payload, idempotencyKey: eventId(payload), matchers: [matcher] }],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ({ auth }) => {
    const forms = parseWithServiceError(
      z.array(
        z.object({ id: z.union([z.number().int().positive(), providerId]), name: formName })
      ),
      await new FormdeskClient(auth).getForms(),
      'Formdesk returned an unexpected form list.'
    );
    return forms.map(form => source(auth.domain, String(form.id), form.name));
  })
  .build();

export const formSubmitted = SlateTrigger.create(spec, {
  key: 'form_submitted',
  name: 'Form Submitted',
  description: 'A form submission reached its configured webhook step.'
})
  .triggerGroup(submissions)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['formId', 'resultId'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ({ input: { type, ...output } }) => ({ type, id: eventId(output), output }))
  .build();
