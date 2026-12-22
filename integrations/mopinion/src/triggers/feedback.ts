import { randomBytes } from 'node:crypto';
import {
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { MopinionClient } from '../lib/client';
import { spec } from '../spec';

const providerId = z.union([z.number().int().positive(), z.string().regex(/^[1-9]\d*$/)]);
const userConfigSchema = z.object({
  reportId: z
    .string()
    .regex(/^[1-9]\d*$/)
    .describe('Numeric ID of the Mopinion report whose webhook you are setting up.')
});
const partialSchema = z.object({ signingSecret: z.string().regex(/^[a-f0-9]{64}$/) });
const registrationSchema = userConfigSchema.extend(partialSchema.shape);
const type = 'feedback.created';
const envelopeSchema = z
  .object({
    _event: z.object({ type: z.string().min(1), created: z.number().int().positive() })
  })
  .passthrough();
const eventSchema = envelopeSchema.extend({
  feedback: z.object({
    _type: z.literal('object'),
    _data: z
      .object({
        id: providerId,
        project_id: providerId,
        survey_id: providerId,
        created: z.string().min(1),
        survey_name: z.string().optional(),
        project_name: z.string().optional(),
        fields: z.object({
          _type: z.literal('list'),
          _data: z.array(z.object({ key: z.string(), label: z.string(), value: z.unknown() }))
        })
      })
      .passthrough()
  })
});
const routingMatcher = (reportId: string | number) => ({ reportId: String(reportId) });
const eventId = (input: z.infer<typeof eventSchema>) =>
  `${input.feedback._data.project_id}:${input.feedback._data.id}`;

export let feedbackEvents = triggerGroup(spec, {
  key: 'feedback',
  name: 'Feedback',
  description: 'Receive new submissions from a Mopinion report.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema,
      fullConfigSchema: registrationSchema,
      setup: async ctx => {
        let signingSecret = randomBytes(32).toString('hex');
        return {
          partialWebhookRegistrationPayload: { signingSecret },
          webhookSetupDocument: [
            'Enter the numeric ID of the Mopinion report here and complete setup before saving or testing the URL in Mopinion.',
            'In that report, go to **Integrations → Webhooks & Apps → New Integration**, then choose **JSON hook**.',
            `Set **API Endpoint** to \`${ctx.input.webhookUrl}\`.`,
            `Enable **Add encoded signature in header** and enter this secret: \`${signingSecret}\`.`,
            'Choose **All data**, or select a specific form and **Send all data inside the feedback item**. Choose **For all new feedback items**, and create the active webhook.'
          ].join('\n\n')
        };
      },
      finish: async ctx => {
        let secret = parseWithServiceError(
          partialSchema,
          ctx.input.partialWebhookRegistrationPayload,
          'Restart Mopinion webhook setup to generate a signing secret.'
        );
        let report = parseWithServiceError(
          userConfigSchema,
          ctx.input.userWebhookRegistrationPayload,
          'Enter a valid numeric Mopinion report ID.'
        );
        return { webhookRegistrationPayload: { ...report, ...secret } };
      }
    },
    process: async ctx => {
      let reject = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn(`mopinion_webhook_${reason}`);
        return skipWebhook(`mopinion_webhook_${reason}`, { status, headers, body: '' });
      };
      let saved = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      let request = ctx.input.request;
      if (request.method !== 'POST') return reject('method_invalid', 405, { Allow: 'POST' });
      let signature = request.headers.get('X-Mopinion-Signature');
      if (!signature || !/^[A-Za-z0-9+/]{43}=$/.test(signature))
        return reject('signature_invalid', 401);
      let raw = new Uint8Array(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: saved.data.signingSecret,
          payload: raw,
          digest: 'base64',
          signature
        })
      )
        return reject('signature_invalid', 401);
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return reject('json_invalid', 400);
      }
      let envelope = envelopeSchema.safeParse(body);
      if (!envelope.success) return reject('envelope_invalid', 400);
      if (envelope.data._event.type !== type) return reject('event_unsupported', 200);
      let event = eventSchema.safeParse(envelope.data);
      if (!event.success) return reject('event_invalid', 400);
      // project_id is not documented as the report ID. The per-report signing secret
      // already identifies the source, so a difference must not drop the delivery.
      if (String(event.data.feedback._data.project_id) !== saved.data.reportId)
        ctx.warn('mopinion_webhook_report_id_differs');
      // The signed occurrence time has no documented replay tolerance or retry
      // horizon. Deduplicate deliveries by the stable report and feedback ID.
      return {
        events: [
          {
            payload: event.data,
            idempotencyKey: eventId(event.data),
            matchers: [routingMatcher(saved.data.reportId)]
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx => {
    let response: unknown = await new MopinionClient(ctx.auth).getReports();
    let reports = parseWithServiceError(
      z.array(z.object({ id: providerId })),
      response,
      'Invalid Mopinion report list.'
    );
    return [...new Set(reports.map(report => String(report.id)))].map(routingMatcher);
  })
  .build();

export let feedbackReceived = SlateTrigger.create(spec, {
  key: 'feedback_received',
  name: 'Feedback Received'
})
  .triggerGroup(feedbackEvents)
  .input(eventSchema)
  .output(
    z.object({
      feedbackId: z.string(),
      reportId: z.string(),
      surveyId: z.string(),
      receivedAt: z.number(),
      created: z.string(),
      surveyName: z.string().nullable(),
      fields: eventSchema.shape.feedback.shape._data.shape.fields.shape._data
    })
  )
  .eventAttributes(['feedbackId', 'reportId', 'surveyId'])
  .matches(payload => {
    let event = eventSchema.safeParse(payload);
    return event.success && event.data._event.type === type;
  })
  .map(async ({ input }) => {
    let data = input.feedback._data;
    return {
      type,
      id: eventId(input),
      output: {
        feedbackId: String(data.id),
        reportId: String(data.project_id),
        surveyId: String(data.survey_id),
        receivedAt: input._event.created,
        created: data.created,
        surveyName: data.survey_name ?? null,
        fields: data.fields._data
      }
    };
  })
  .build();
