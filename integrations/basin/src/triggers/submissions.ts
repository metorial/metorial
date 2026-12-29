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

const id = z.int().positive();
const endpointId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const formSchema = z.object({
  formId: id.describe('Numeric Basin form ID from list_forms.'),
  formEndpointId: endpointId.describe('ID after /f/ in the same form’s endpoint URL.')
});
const registration = formSchema.extend({
  signingSecret: z
    .string()
    .trim()
    .min(1)
    .max(512)
    .describe('The signing secret from the Basin webhook’s edit page.')
});
const bodySchema = z.object({
  form_id: endpointId,
  submission_id: z
    .string()
    .regex(/^[1-9]\d*$/)
    .transform(Number)
    .pipe(id)
});
const metadataSchema = z.object({
  form_id: id,
  created_at: z.iso.datetime({ offset: true }),
  spam: z.boolean(),
  trash: z.boolean()
});
const fields = z.record(z.string(), z.unknown());
const responseFields = z.object({ id, payload_params: fields.nullish() });
const documentedReadback = responseFields.extend({ submission: metadataSchema });
const flatReadback = responseFields.extend(metadataSchema.shape);
const output = z.object({
  formId: id,
  submissionId: id,
  createdAt: metadataSchema.shape.created_at,
  fields
});
const payload = output.pick({ formId: true, submissionId: true }).extend({
  type: z.literal('submission.received')
});
const formMatcher = ({ formId, formEndpointId }: z.infer<typeof formSchema>) => ({
  formId,
  formEndpointId
});
const routingPageBudget = 10;
const template = '{"form_id":"{{form_id}}","submission_id":"{{self_id}}"}';

export const submissions = triggerGroup(spec, {
  key: 'form_submissions',
  name: 'Form Submissions',
  eventSchema: payload
})
  .routingMatchers(async ctx => {
    const api = new Client(ctx.auth);
    const forms = new Map<string, ReturnType<typeof formMatcher>>();
    for (let page = 1; page <= routingPageBudget; page++) {
      const results = await api.listForms({ page });
      if (!results.length) return [...forms.values()];
      for (const form of results) {
        // Basin's API schema makes uuid nullable; such a form has no endpoint ID to route.
        if (form.uuid === null) continue;
        const match = formMatcher(
          parseWithServiceError(
            formSchema,
            { formId: form.id, formEndpointId: form.uuid },
            'Basin returned an invalid form identity.'
          )
        );
        forms.set(JSON.stringify(match), match);
      }
    }
    ctx.warn('basin_webhook_form_discovery_limit');
    return [...forms.values()];
  })
  .webhook({
    manualRegistration: {
      userConfigSchema: registration,
      fullConfigSchema: registration,
      async setup({ input: { webhookUrl } }) {
        return {
          webhookSetupDocument: [
            'In the Basin form dashboard, go to **Integrations → Webhooks** and create a dedicated webhook for this connection.',
            'Use `https://example.invalid/basin-setup` as the temporary URL, select **Custom** format, and leave the spam-delivery option off.',
            'Save the webhook. Under **Edit Custom Format**, set the content type to `application/json` and use this exact template:',
            `\`\`\`json\n${template}\n\`\`\``,
            'On the webhook’s edit page, reveal the **Webhook Signing** secret. Enter it here with the numeric form ID from **List Forms** and the endpoint ID after `/f/` from that same form.',
            'Complete this setup before saving the final URL or testing delivery; the URL rejects requests until setup is complete.',
            `Then edit the same Basin webhook and replace the temporary URL with \`${webhookUrl}\`.`,
            'Delete the webhook from the Basin dashboard when you stop using it.'
          ].join('\n\n'),
          partialWebhookRegistrationPayload: {}
        };
      },
      async finish({ input }) {
        return {
          webhookRegistrationPayload: parseWithServiceError(
            registration,
            input.userWebhookRegistrationPayload,
            'Enter the Basin form IDs and the webhook signing secret.'
          )
        };
      }
    },
    async process(ctx) {
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `basin_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers });
      };
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('invalid_registration', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST') return reject('invalid_method', 405, { Allow: 'POST' });
      const signature = request.headers.get('X-Basin-Signature');
      if (!signature || !/^sha256=[a-f0-9]{64}$/.test(signature)) {
        return reject('invalid_signature', 401);
      }
      let raw: Uint8Array;
      try {
        raw = new Uint8Array(await request.arrayBuffer());
      } catch {
        return reject('invalid_json', 400);
      }
      if (
        !verifyHmacSignature({
          secret: saved.data.signingSecret,
          payload: raw,
          signature,
          prefix: 'sha256=',
          digest: 'hex'
        })
      ) {
        return reject('invalid_signature', 401);
      }
      let decoded: unknown;
      try {
        decoded = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return reject('invalid_json', 400);
      }
      const body = bodySchema.safeParse(decoded);
      if (!body.success) return reject('invalid_payload', 400);
      const { formId, formEndpointId } = saved.data;
      if (body.data.form_id !== String(formId) && body.data.form_id !== formEndpointId) {
        return reject('form_mismatch', 403);
      }
      // Basin signs the raw template, but does not document a delivery timestamp.
      const submissionId = body.data.submission_id;
      return {
        events: [
          {
            payload: { type: 'submission.received', formId, submissionId },
            matchers: [formMatcher(saved.data)],
            idempotencyKey: `${formId}:${submissionId}`
          }
        ],
        response: { status: 200 }
      };
    }
  })
  .build();

export const submissionReceived = SlateTrigger.create(spec, {
  key: 'submission_received',
  name: 'Form Submission Received'
})
  .triggerGroup(submissions)
  .input(payload)
  .output(output)
  .eventAttributes(['formId', 'submissionId'])
  .matches(value => payload.safeParse(value).success)
  .map(async ({ input: { type, formId, submissionId }, auth }) => {
    const raw = await new Client(auth).getSubmission(submissionId);
    const submission = parseWithServiceError(
      Object.hasOwn(raw, 'submission') ? documentedReadback : flatReadback,
      raw,
      'Basin returned an invalid submission.'
    );
    const metadata = 'submission' in submission ? submission.submission : submission;
    if (submission.id !== submissionId || metadata.form_id !== formId) {
      throw createApiServiceError('The Basin submission does not belong to this webhook.');
    }
    if (metadata.spam || metadata.trash) {
      throw createApiServiceError('The Basin submission is no longer in the inbox.');
    }
    return {
      id: `${formId}:${submissionId}`,
      type,
      output: {
        formId,
        submissionId,
        createdAt: metadata.created_at,
        fields: submission.payload_params ?? {}
      }
    };
  })
  .build();
