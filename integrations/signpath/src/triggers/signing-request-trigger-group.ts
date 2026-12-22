import { randomBytes } from 'node:crypto';
import {
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { spec } from '../spec';

const organizationId = z.uuid();
const userConfig = z.object({
  organizationId: organizationId.describe(
    'Organization ID from the SignPath organization page.'
  )
});
const partialConfig = z.object({ secret: z.string().regex(/^[a-f0-9]{64}$/) });
const registration = userConfig.extend(partialConfig.shape);
const statuses = ['Completed', 'Failed', 'Denied', 'Canceled'] as const;
const eventSchema = z.object({
  organizationId,
  signingRequestId: z.uuid(),
  status: z.enum(statuses)
});
const envelope = z.object({
  OrganizationId: organizationId,
  SigningRequestId: z.uuid(),
  Status: z.string().min(1)
});
const matcher = (id: string) => ({ organizationId: id.toLowerCase() });
const eventId = (event: z.infer<typeof eventSchema>) =>
  `${event.organizationId}:${event.signingRequestId}:${event.status}`;

// https://docs.signpath.io/build-system-integration#webhook-notifications
export const signingRequests = triggerGroup(spec, {
  key: 'signing_request_status',
  name: 'Signing Request Status',
  description: 'Receives final signing request statuses from configured SignPath projects.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: userConfig,
      fullConfigSchema: registration,
      setup: async ctx => {
        const secret = randomBytes(32).toString('hex');
        return {
          partialWebhookRegistrationPayload: { secret },
          webhookSetupDocument: [
            '1. Enter your SignPath organization ID and finish this setup before saving or testing the URL in SignPath. Requests are rejected until setup is complete.',
            '2. As a project configurator, open **Webhooks** for each project you want to monitor in that organization.',
            `3. Add a webhook with URL \`${ctx.input.webhookUrl}\` and set its **Authentication** value to \`Bearer ${secret}\`. Use this value only for the webhook; do not use your SignPath API token.`
          ].join('\n')
        };
      },
      finish: async ctx => ({
        webhookRegistrationPayload: {
          ...parseWithServiceError(
            partialConfig,
            ctx.input.partialWebhookRegistrationPayload,
            'Restart SignPath webhook setup to generate a new authentication value.'
          ),
          ...parseWithServiceError(
            userConfig,
            ctx.input.userWebhookRegistrationPayload,
            'Enter a valid SignPath organization ID.'
          )
        }
      })
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `signpath_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      // SignPath supplies a configured header; its notifications do not include a timestamp.
      if (
        !timingSafeStringEqual(
          `Bearer ${saved.data.secret}`,
          request.headers.get('Authentication')
        )
      )
        return skip('authentication_invalid', 401);
      let raw: unknown;
      try {
        raw = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return skip('json_invalid', 400);
      }
      const body = envelope.safeParse(raw);
      if (!body.success) return skip('envelope_invalid', 400);
      const identity = matcher(body.data.OrganizationId);
      if (identity.organizationId !== matcher(saved.data.organizationId).organizationId)
        return skip('organization_mismatch', 403);
      const status = eventSchema.shape.status.safeParse(body.data.Status);
      if (!status.success) return skip('event_unsupported', 200);
      const payload = {
        ...identity,
        signingRequestId: body.data.SigningRequestId.toLowerCase(),
        status: status.data
      };
      return {
        events: [{ payload, idempotencyKey: eventId(payload), matchers: [identity] }],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx => {
    if (!ctx.auth?.token) return [];
    const id = organizationId.safeParse(ctx.auth.organizationId ?? ctx.config.organizationId);
    return id.success ? [matcher(id.data)] : [];
  })
  .build();

export const signingRequestTriggers = statuses.map(status => {
  const suffix = status.toLowerCase();
  const schema = eventSchema.extend({ status: z.literal(status) });
  return SlateTrigger.create(spec, {
    key: `signing_request_${suffix}`,
    name: `Signing Request ${status}`
  })
    .triggerGroup(signingRequests)
    .input(schema)
    .output(schema)
    .eventAttributes(['organizationId', 'signingRequestId', 'status'])
    .matches(payload => schema.safeParse(payload).success)
    .map(async ctx => ({
      type: `signing_request.${suffix}`,
      id: eventId(ctx.input),
      output: ctx.input
    }))
    .build();
});
