import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { currentAuth } from '../lib/auth-state';
import { spec } from '../spec';

const numericId = z.number().int().positive();
const organizationId = z.string().regex(/^[1-9]\d*$/);
const httpsUrl = z.url({ protocol: /^https$/ });
const userConfig = z.object({
  organizationId: organizationId.meta({
    title: 'Organization ID',
    description:
      'The organizationId returned by Get Current Context on your Greenhouse connection.'
  }),
  clientId: z.string().trim().min(1).max(512).meta({
    title: 'Credential Client ID',
    description: 'The clientId returned by Get Current Context for the intended recipient.'
  }),
  subjectId: z.string().trim().max(512).optional().meta({
    title: 'Credential Subject ID',
    description: 'The subjectId returned by Get Current Context. Leave blank if absent.'
  }),
  secret: z.string().min(32).max(256).meta({
    title: 'Webhook Secret Key',
    description:
      'A new random secret of at least 32 characters. Use the same value in the Greenhouse webhook.'
  })
});
const registration = userConfig.extend({ endpoint: httpsUrl });
const envelope = z.object({
  action: z.string().min(1),
  organization_id: numericId.optional(),
  payload: z.unknown()
});
const interview = z.object({
  id: numericId,
  application_id: numericId,
  job_id: numericId.nullish(),
  job_interview_id: numericId.nullish(),
  starts_at: z.iso.datetime({ offset: true }).nullish(),
  ends_at: z.iso.datetime({ offset: true }).nullish(),
  all_day_start_on: z.iso.date().nullish(),
  all_day_end_on: z.iso.date().nullish(),
  updated_at: z.iso.datetime({ offset: true }).nullish(),
  status: z.string().nullish()
});
const output = z.object({
  organizationId,
  deliveryId: z.string(),
  interviewId: z.string(),
  applicationId: z.string(),
  jobId: z.string().optional(),
  startsAt: z.string().nullish(),
  endsAt: z.string().nullish(),
  allDayStartOn: z.iso.date().nullish(),
  allDayEndOn: z.iso.date().nullish(),
  status: z.string().nullish(),
  interview
});
const event = output.extend({
  type: z.literal('interview.scheduled_or_updated'),
  eventId: z.string()
});
const matcher = (identity: {
  organizationId: string;
  clientId: string;
  subjectId?: string;
}) => ({
  organizationId: identity.organizationId,
  clientId: identity.clientId,
  subjectId: identity.subjectId || null
});
export const interviewEvents = triggerGroup(spec, {
  key: 'interview_events',
  name: 'Interview Events',
  eventSchema: event
})
  .webhook({
    manualRegistration: {
      userConfigSchema: userConfig,
      fullConfigSchema: registration,
      async setup(ctx) {
        return {
          webhookSetupDocument: [
            '1. Run **Get Current Context** on the Greenhouse connection authorized to receive these events. Enter its organization ID, client ID, subject ID if present, and a new random Webhook Secret Key above.',
            '2. Finish and save this setup before creating or testing the webhook in Greenhouse. The receive URL rejects pings until setup is complete.',
            '3. In Greenhouse Recruiting, go to **Configure → Dev Center → Web Hooks**. You need the **Manage and configure webhooks** permission.',
            '4. Name an **Interview scheduled or updated** webhook and enter an error-recipient email. Paste this Endpoint URL and the same Secret Key:',
            `   \`${ctx.input.webhookUrl}\``,
            '5. Confirm that a test interview reaches the intended recipient. Greenhouse can show the webhook as active even when the receive URL cannot verify the secret.'
          ].join('\n'),
          partialWebhookRegistrationPayload: { endpoint: ctx.input.webhookUrl }
        };
      },
      async finish(ctx) {
        if (ctx.input.partialWebhookRegistrationPayload.endpoint !== ctx.input.webhookUrl)
          throw createApiServiceError(
            'The Greenhouse webhook URL changed. Restart setup with the current URL.'
          );
        return {
          webhookRegistrationPayload: parseWithServiceError(
            registration,
            { ...ctx.input.userWebhookRegistrationPayload, endpoint: ctx.input.webhookUrl },
            'Enter the intended Greenhouse organization and credential IDs and a webhook secret of at least 32 characters.'
          )
        };
      }
    },
    async process(ctx) {
      const reject = (reason: string, status: number) => {
        const code = `greenhouse_webhook_${reason}`;
        if (status === 200) ctx.info({ message: code });
        else ctx.warn({ message: code });
        return skipWebhook(code, {
          status,
          body: '',
          ...(status === 405 && { headers: { Allow: 'POST' } })
        });
      };
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST') return reject('method_invalid', 405);
      const signature = request.headers.get('signature');
      if (!signature || !/^sha256 [a-f0-9]{64}$/.test(signature))
        return reject('signature_invalid', 401);
      const raw = new Uint8Array(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: saved.data.secret,
          signature,
          digest: 'hex',
          prefix: 'sha256 ',
          payload: raw
        })
      )
        return reject('signature_invalid', 401);
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return reject('body_invalid', 400);
      }
      const parsed = envelope.safeParse(body);
      if (!parsed.success) return reject('envelope_invalid', 400);
      const { action, organization_id, payload } = parsed.data;
      if (action === 'ping') {
        const ping = z.object({ endpoint_url: httpsUrl }).safeParse(payload);
        if (!ping.success) return reject('ping_invalid', 400);
        if (
          organization_id !== undefined &&
          String(organization_id) !== saved.data.organizationId
        )
          return reject('organization_mismatch', 403);
        if (ping.data.endpoint_url !== saved.data.endpoint)
          return reject('endpoint_mismatch', 403);
        return { events: [], response: { status: 200, body: '' } };
      }
      if (action !== 'interview_scheduled') return reject('event_unsupported', 200);
      if (organization_id === undefined) return reject('organization_missing', 400);
      if (String(organization_id) !== saved.data.organizationId)
        return reject('organization_mismatch', 403);
      const details = z.object({ interview }).safeParse(payload);
      const deliveryId = request.headers.get('greenhouse-event-id');
      if (!details.success || !deliveryId?.trim()) return reject('event_invalid', 400);
      const item = details.data.interview;
      // The protocol signs no delivery timestamp or header. Deduplicate identical signed bodies.
      const eventId = createHash('sha256').update(raw).digest('hex');
      return {
        events: [
          {
            idempotencyKey: eventId,
            matchers: [matcher(saved.data)],
            payload: {
              type: 'interview.scheduled_or_updated',
              eventId,
              deliveryId,
              organizationId: saved.data.organizationId,
              interviewId: String(item.id),
              applicationId: String(item.application_id),
              jobId: item.job_id == null ? undefined : String(item.job_id),
              startsAt: item.starts_at,
              endsAt: item.ends_at,
              allDayStartOn: item.all_day_start_on,
              allDayEndOn: item.all_day_end_on,
              status: item.status,
              interview: item
            }
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx => [matcher(currentAuth(ctx.auth))])
  .build();

export const interviewScheduledOrUpdated = SlateTrigger.create(spec, {
  key: 'interview_scheduled_or_updated',
  name: 'Interview Scheduled or Updated'
})
  .triggerGroup(interviewEvents)
  .input(event)
  .output(output)
  .eventAttributes(['organizationId', 'interviewId', 'applicationId', 'jobId', 'status'])
  .matches(payload => event.safeParse(payload).success)
  .map(async ({ input: { type, eventId, ...output } }) => ({ type, id: eventId, output }))
  .build();
