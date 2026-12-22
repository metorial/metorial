import { Buffer } from 'node:buffer';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { signingSecret, webhookFingerprint } from '../lib/webhook-identity';
import { spec } from '../spec';

const type = 'form.submitted';
const registration = z.object({
  signingSecret: signingSecret.describe(
    'The signing secret from the Forminit Send webhook step.'
  )
});
const deliveryId = z.string().regex(/^wh_[A-Za-z0-9_-]+$/);
const form = z.object({
  event: z.literal(type),
  formName: z.string().min(1),
  id: z.string().min(1),
  submissionStatus: z.string(),
  data: z.record(z.string(), z.unknown()),
  ai: z.record(z.string(), z.unknown()).optional()
});
const payload = form.extend({ deliveryId });
const outputSchema = form.omit({ event: true, id: true }).extend({ submissionId: z.string() });
const matcher = (fingerprint: string) => ({ webhookFingerprint: fingerprint });

export const submissions = triggerGroup(spec, {
  key: 'submissions',
  name: 'Form Submissions',
  eventSchema: payload
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registration,
      fullConfigSchema: registration,
      async setup({ input }) {
        return {
          webhookSetupDocument: [
            '1. In Forminit, open your form’s **Workflow**, add a **Send webhook** step beneath **Submission received** or its matching branch, and copy the step’s signing secret.',
            '2. Use that secret in the Forminit connection’s optional **Webhook Signing Secret** field and in this setup. Complete this setup **before saving or testing** the endpoint in Forminit.',
            `3. In the Forminit step, enter \`${input.webhookUrl}\`, select **Test**, then **Publish**.`,
            '4. To stop deliveries, remove or disable the step and publish the workflow changes.'
          ].join('\n\n'),
          partialWebhookRegistrationPayload: {}
        };
      },
      async finish({ input }) {
        if (!input.webhookUrl.startsWith('https://'))
          throw createApiServiceError('Use an HTTPS destination for Forminit webhooks.');
        return {
          webhookRegistrationPayload: parseWithServiceError(
            registration,
            {
              ...input.partialWebhookRegistrationPayload,
              ...input.userWebhookRegistrationPayload
            },
            'Enter the signing secret from the Forminit Send webhook step.'
          )
        };
      }
    },
    async process(ctx) {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `getform_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const id = deliveryId.safeParse(request.headers.get('forminit-webhook-id'));
      const timestamp = request.headers.get('forminit-webhook-timestamp') ?? '';
      const signature = request.headers.get('forminit-webhook-signature') ?? '';
      if (!id.success || !/^\d+$/.test(timestamp) || !/^v1=[a-f0-9]{64}$/.test(signature))
        return skip('signature_invalid', 401);
      if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300)
        return skip('signature_stale', 401);
      const raw = Buffer.from(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: saved.data.signingSecret,
          signature,
          payload: Buffer.concat([Buffer.from(`v1.${id.data}.${timestamp}.`), raw]),
          prefix: 'v1=',
          digest: 'hex'
        })
      )
        return skip('signature_invalid', 401);

      // The secret belongs to one workflow step; the header identifies a delivery, not a form.
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('json_invalid', 400);
      }
      const envelope = z.object({ event: z.string().optional() }).safeParse(body);
      if (!envelope.success) return skip('envelope_invalid', 400);
      // Forminit signs URL tests like production and does not document a test discriminator.
      // Acknowledge authenticated non-production objects without treating them as submissions.
      if (!envelope.data.event) return { events: [], response: { status: 200, body: '' } };
      if (envelope.data.event !== type) return skip('event_unsupported', 200);
      const submission = form.safeParse(body);
      if (!submission.success) return skip('event_invalid', 400);
      return {
        events: [
          {
            payload: { ...submission.data, deliveryId: id.data },
            matchers: [matcher(webhookFingerprint(saved.data.signingSecret))],
            idempotencyKey: id.data
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ({ auth, config }) =>
    config.apiVersion !== 'v1' && auth.webhookFingerprint
      ? [matcher(auth.webhookFingerprint)]
      : []
  )
  .build();

export const formSubmitted = SlateTrigger.create(spec, {
  key: 'form_submitted',
  name: 'Form Submitted',
  description: 'A new Forminit submission reached its configured webhook step.'
})
  .triggerGroup(submissions)
  .input(payload)
  .output(outputSchema)
  .eventAttributes(['submissionId', 'formName'])
  .matches(value => payload.safeParse(value).success)
  .map(async ({ input: { deliveryId, id, event, ...output } }) => ({
    id: deliveryId,
    type: event,
    output: { ...output, submissionId: id }
  }))
  .build();
