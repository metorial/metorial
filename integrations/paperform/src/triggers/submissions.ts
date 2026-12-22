import { randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const idSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const userConfigSchema = z.object({
  formId: idSchema.describe('Paperform form ID (not the slug), from list_forms.')
});
const secretSchema = z.string().regex(/^[0-9a-f]{64}$/);
const fullConfigSchema = userConfigSchema.extend({ secret: secretSchema });
const secretHeader = 'X-Paperform-Webhook-Secret';
const envelope = z.object({ submission_id: idSchema, data: z.array(z.looseObject({})) });
const rowSchema = z.object({
  id: idSchema,
  form_id: idSchema,
  created_at_utc: z.iso.datetime({ offset: true }),
  data: z.record(z.string(), z.unknown())
});
const output = z.object({
  formId: idSchema,
  submissionId: rowSchema.shape.id,
  createdAt: rowSchema.shape.created_at_utc,
  answers: rowSchema.shape.data
});
const payload = output.pick({ formId: true, submissionId: true }).extend({
  type: z.literal('submission.created')
});
const formMatcher = (formId: string) => ({ formId });
const routingPageSize = 100;
const routingPageBudget = 10;

export const submissions = triggerGroup(spec, {
  key: 'form_submissions',
  name: 'Form Submissions',
  eventSchema: payload
})
  .routingMatchers(async ctx => {
    const api = new Client(ctx.auth);
    const forms = new Set<string>();
    let skip = 0;
    for (let page = 0; page < routingPageBudget; page++) {
      const { results, has_more: hasMore } = await api.listForms({
        limit: routingPageSize,
        skip
      });
      for (const form of results) {
        forms.add(
          parseWithServiceError(idSchema, form?.id, 'Paperform returned an invalid form ID.')
        );
      }
      if (!hasMore) return [...forms].map(formMatcher);
      if (!results.length) {
        throw createApiServiceError('Paperform reported more forms without returning a page.');
      }
      skip += results.length;
    }
    ctx.warn('paperform_webhook_form_discovery_limit');
    return [...forms].map(formMatcher);
  })
  .webhook({
    manualRegistration: {
      userConfigSchema,
      fullConfigSchema,
      async setup({ input: { webhookUrl } }) {
        const secret = randomBytes(32).toString('hex');
        return {
          webhookSetupDocument: [
            'Choose the connected Paperform form and enter its form ID from **List Forms**.',
            'Complete this setup before creating or testing the webhook; the URL rejects requests until setup is complete.',
            'In the form editor, go to **After Submission → Integrations & Webhooks → Webhooks → Add Webhook**.',
            `Set the URL to \`${webhookUrl}\` and choose **New Submission**.`,
            `Turn on **Custom headers**, add \`${secretHeader}\` with the value \`${secret}\`, then create the webhook.`,
            'Keep this header value private and use it only for this webhook. Delete the webhook in Paperform when you stop using it.'
          ].join('\n\n'),
          partialWebhookRegistrationPayload: { secret }
        };
      },
      async finish({ input }) {
        const webhookRegistrationPayload = parseWithServiceError(
          fullConfigSchema,
          {
            formId: input.userWebhookRegistrationPayload?.formId,
            secret: input.partialWebhookRegistrationPayload?.secret
          },
          'Provide the Paperform form ID and complete webhook setup.'
        );
        return { webhookRegistrationPayload };
      }
    },
    async process(ctx) {
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `paperform_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers });
      };
      const saved = fullConfigSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('invalid_registration', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST') return reject('invalid_method', 405, { Allow: 'POST' });
      if (!timingSafeStringEqual(saved.data.secret, request.headers.get(secretHeader))) {
        return reject('invalid_secret', 401);
      }
      let raw: unknown;
      try {
        raw = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return reject('invalid_json', 400);
      }
      const body = envelope.safeParse(raw);
      if (!body.success) return reject('invalid_payload', 400);
      const { formId } = saved.data;
      const submissionId = body.data.submission_id;
      // Paperform does not send the form ID or sign the body. The separate
      // per-registration header binds routing; mapping checks the scoped API
      // response before releasing any submission data.
      return {
        events: [
          {
            payload: { type: 'submission.created', formId, submissionId },
            matchers: [formMatcher(formId)],
            idempotencyKey: JSON.stringify([formId, submissionId])
          }
        ],
        response: { status: 200 }
      };
    }
  })
  .build();

export const submissionCreated = SlateTrigger.create(spec, {
  key: 'submission_created',
  name: 'Form Submission Created'
})
  .triggerGroup(submissions)
  .input(payload)
  .output(output)
  .eventAttributes(['formId', 'submissionId'])
  .matches(value => payload.safeParse(value).success)
  .map(async ({ input: { type, formId, submissionId }, auth }) => {
    const submission = parseWithServiceError(
      rowSchema,
      await new Client(auth).getFormSubmission(formId, submissionId),
      'Paperform returned an invalid submission.'
    );
    if (submission.id !== submissionId || submission.form_id !== formId) {
      throw createApiServiceError('The Paperform submission does not belong to this webhook.');
    }
    return {
      id: JSON.stringify([formId, submissionId]),
      type,
      output: {
        formId,
        submissionId,
        createdAt: submission.created_at_utc,
        answers: submission.data
      }
    };
  })
  .build();
