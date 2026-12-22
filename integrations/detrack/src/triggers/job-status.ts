import { createHash, randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { spec } from '../spec';

const secretHeader = 'X-Detrack-Webhook-Secret';
const identityHeader = 'X-Detrack-Key-Fingerprint';
const digest = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');
const hexString = z.string().regex(/^[a-f0-9]{64}$/);
const userConfigSchema = z.object({
  keyFingerprint: hexString
    .describe(
      'Lowercase SHA-256 fingerprint of the connected Detrack API key. Do not enter the key.'
    )
    .meta({ title: 'API Key Fingerprint' })
});
const partialConfigSchema = z.object({ secret: hexString });
const registrationSchema = userConfigSchema.extend(partialConfigSchema.shape);
const identity = (keyFingerprint: string) => ({ keyFingerprint });

const dateTime = z.iso.datetime({ offset: true });
const text = z.string().min(1);
const nullableText = z.string().nullish();
const milestoneSchema = z.object({
  status: text,
  created_at: dateTime,
  assign_to: nullableText,
  reason: nullableText
});
const pushSchema = z.object({
  id: text,
  do_number: text,
  date: z.iso.date(),
  type: z.enum(['Delivery', 'Collection']),
  status: text,
  primary_job_status: text.optional(),
  tracking_status: nullableText,
  tracking_status_code: nullableText,
  assign_to: nullableText,
  reason: nullableText,
  created_at: dateTime.optional(),
  updated_at: dateTime.nullish(),
  head_to_delivery_at: dateTime.nullish(),
  head_to_pick_up_at: dateTime.nullish(),
  pod_at: dateTime.nullish(),
  milestones: z.array(milestoneSchema).optional()
});
const eventSchema = z.object({
  jobId: text,
  doNumber: text,
  jobDate: z.iso.date(),
  jobType: pushSchema.shape.type,
  status: text,
  primaryStatus: nullableText,
  trackingStatus: nullableText,
  trackingStatusCode: nullableText,
  assignee: nullableText,
  reason: nullableText,
  recordedAt: dateTime.nullable(),
  lastMilestone: milestoneSchema.nullable()
});
type JobEvent = z.infer<typeof eventSchema>;
type JobPush = z.infer<typeof pushSchema>;
const latestMilestone = (milestones: JobPush['milestones'] = [], status?: string) =>
  milestones.reduce<JobEvent['lastMilestone']>(
    (last, item) =>
      (status === undefined || item.status === status) &&
      (!last || Date.parse(item.created_at) > Date.parse(last.created_at))
        ? item
        : last,
    null
  );
const podStatuses = new Set(['completed', 'completed_partial', 'failed']);
const recordedAt = (job: JobPush, milestone: JobEvent['lastMilestone']) => {
  if (job.updated_at) return job.updated_at;
  const createdAt = job.created_at ?? null;
  if (podStatuses.has(job.status)) {
    const outcomeAt = latestMilestone(job.milestones, job.status)?.created_at;
    return job.pod_at ?? outcomeAt ?? createdAt;
  }
  const collection = job.type === 'Collection';
  const headingStatus = collection ? 'head_to_pick_up' : 'head_to_delivery';
  // The job can still be dispatched while its tracking or milestone records Heading To.
  if (
    job.status === headingStatus ||
    ((job.status === 'dispatched' || job.status === 'in_transit') &&
      (job.tracking_status_code === headingStatus || milestone?.status === headingStatus))
  ) {
    const headingAt = collection ? job.head_to_pick_up_at : job.head_to_delivery_at;
    const milestoneAt = latestMilestone(job.milestones, headingStatus)?.created_at;
    return headingAt ?? milestoneAt ?? createdAt;
  }
  return milestone?.created_at ?? createdAt;
};
const eventId = (event: JobEvent) =>
  `job.status_updated:${digest(
    JSON.stringify([
      event.jobId,
      event.status,
      event.primaryStatus ?? null,
      event.trackingStatusCode ?? null,
      event.assignee ?? null,
      event.recordedAt,
      event.lastMilestone?.status ?? null,
      event.lastMilestone?.created_at ?? null
    ])
  )}`;

export const jobStatus = triggerGroup(spec, {
  key: 'job_status',
  name: 'Detrack Job Status',
  description: 'Receive status updates for delivery and collection jobs from Detrack.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema,
      fullConfigSchema: registrationSchema,
      async setup({ input }) {
        const url = z.url({ protocol: /^https$/ }).safeParse(input.webhookUrl);
        if (!url.success) {
          throw createApiServiceError('A valid HTTPS URL is required for Detrack webhooks.');
        }
        const secret = randomBytes(32).toString('hex');
        return {
          webhookSetupDocument: [
            '1. Use a Detrack account administrator and connect an API key authorized to see all jobs sent by the webhook.',
            '2. Compute the lowercase SHA-256 fingerprint of that exact API key locally, with no trailing newline. Enter the fingerprint as the API Key Fingerprint and finish this setup before entering or testing the URL in Detrack.',
            '3. In the Detrack web dashboard, open **Integrations > Webhook**. Set the webhook URL to the following:',
            `   \`${url.data}\``,
            '4. Under **Webhook Auth Type**, select **Custom Headers**. Add the following two headers:',
            `   - \`${identityHeader}\`: the API key fingerprint from step 2, not the API key itself.`,
            `   - \`${secretHeader}\`: \`${secret}\``,
            '5. Enable the job status triggers you want for delivery or collection. Leave the separate driver assignment-only notification off. Save and send a test job status update.',
            'To disconnect, remove this webhook URL and its custom headers from Detrack. Repeat setup if you rotate your API key.'
          ].join('\n'),
          partialWebhookRegistrationPayload: { secret }
        };
      },
      async finish({ input }) {
        const partial = parseWithServiceError(
          partialConfigSchema,
          input.partialWebhookRegistrationPayload,
          'Detrack webhook setup is incomplete. Start setup again.'
        );
        const config = parseWithServiceError(
          userConfigSchema,
          input.userWebhookRegistrationPayload,
          'Enter the 64-character lowercase API Key Fingerprint, not the API key.'
        );
        return { webhookRegistrationPayload: { ...config, ...partial } };
      }
    },
    async process(ctx) {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (
        reason: string,
        status: number,
        body: string,
        headers?: Record<string, string>
      ) => {
        const code = `detrack_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, body, headers });
      };
      const saved = registrationSchema.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500, 'Invalid webhook setup.');
      if (request.method !== 'POST') {
        return skip('method_not_allowed', 405, 'Use POST.', { allow: 'POST' });
      }
      const secret = request.headers.get(secretHeader);
      if (
        !hexString.safeParse(secret).success ||
        !timingSafeStringEqual(saved.data.secret, secret)
      ) {
        return skip('secret_invalid', 401, 'Invalid webhook credentials.');
      }
      const fingerprint = request.headers.get(identityHeader);
      if (
        !hexString.safeParse(fingerprint).success ||
        !timingSafeStringEqual(saved.data.keyFingerprint, fingerprint)
      ) {
        return skip('identity_mismatch', 403, 'Webhook connection does not match.');
      }
      let raw: unknown;
      try {
        raw = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return skip('body_invalid', 400, 'Invalid JSON body.');
      }
      const parsed = pushSchema.safeParse(raw);
      if (!parsed.success)
        return skip('payload_invalid', 400, 'Invalid Detrack v2 job payload.');
      const job = parsed.data;
      const lastMilestone = latestMilestone(job.milestones);
      const payload: JobEvent = {
        jobId: job.id,
        doNumber: job.do_number,
        jobDate: job.date,
        jobType: job.type,
        status: job.status,
        primaryStatus: job.primary_job_status,
        trackingStatus: job.tracking_status,
        trackingStatusCode: job.tracking_status_code,
        assignee: job.assign_to,
        reason: job.reason,
        lastMilestone,
        recordedAt: recordedAt(job, lastMilestone)
      };
      return {
        events: [
          {
            payload,
            matchers: [identity(saved.data.keyFingerprint)],
            idempotencyKey: eventId(payload)
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ({ auth }) =>
    auth.token?.trim() ? [identity(digest(auth.token))] : []
  )
  .build();

export const jobStatusUpdated = SlateTrigger.create(spec, {
  key: 'job_status_updated',
  name: 'Job Status Updated',
  description: 'Detrack reports a configured status update for a delivery or collection job.'
})
  .triggerGroup(jobStatus)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['jobId', 'doNumber', 'jobType', 'status', 'trackingStatusCode'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ({ input }) => ({
    type: 'job.status_updated',
    id: eventId(input),
    output: input
  }))
  .build();
