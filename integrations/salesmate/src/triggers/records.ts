import { randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import {
  createClient,
  normalizeSalesmateDomain,
  resolveSalesmateDomain
} from '../lib/helpers';
import { spec } from '../spec';

const secretHeader = 'x-callback-secret';
const workspace = z
  .string()
  .regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.salesmate\.io)?$/i);
const matcher = (workspace: string) => ({ workspace });
const userConfig = z.object({
  workspace: workspace.describe(
    'Your Salesmate workspace subdomain, such as demo for demo.salesmate.io.'
  )
});
const secretConfig = z.object({ secret: z.string().regex(/^[a-f0-9]{64}$/) });
const registration = userConfig.extend(secretConfig.shape);
const moduleSchema = z.enum(['contact', 'deal']);
const recordId = z.string().regex(/^[1-9]\d{0,19}$/);
const iso = z.string().datetime({ offset: true });
const millis = z.string().regex(/^[1-9]\d{12}$/);
const envelope = z.object({
  workspace,
  module: z.string().min(1),
  recordId: z.union([recordId, z.number().int().positive()]),
  modifiedAt: z.union([
    iso,
    millis,
    z.number().int().min(1_000_000_000_000).max(9_999_999_999_999)
  ])
});
const eventSchema = z.object({ workspace, module: moduleSchema, recordId, modifiedAt: iso });
const eventId = (value: z.infer<typeof eventSchema>) =>
  `${value.workspace}:${value.module}:${value.recordId}:${value.modifiedAt}`;

export const salesmateRecordEvents = triggerGroup(spec, {
  key: 'record_changes',
  name: 'Record Changes',
  description: 'Receive contact and deal changes from Salesmate Smart Flows.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: userConfig,
      fullConfigSchema: registration,
      async setup({ input }) {
        const secret = randomBytes(32).toString('hex');
        return {
          webhookSetupDocument: [
            'Finish this setup **before saving or testing** the webhook URL in Salesmate.',
            'Enter your Salesmate workspace below. Use its subdomain as a fixed value in the flow body.',
            'In Salesmate Smart Flows, create a trigger-based flow using **Record Created or Updated**, then choose the Contact or Deal module.',
            `Add the **API Call/ Webhook** action: POST to \`${input.webhookUrl}\`.`,
            `Set the headers \`Content-Type: application/json\` and \`${secretHeader}: ${secret}\`. Use this secret only for these flows; it is not your Salesmate API key.`,
            'Choose raw JSON. Use this body for a contact flow. Replace `demo` with your subdomain and use the flow variable picker to replace the two example values with the triggering record’s ID and Last Modified At (ISO 8601 with timezone or Unix milliseconds):',
            '```json\n{"workspace":"demo","module":"contact","recordId":"42","modifiedAt":"2026-01-02T03:04:05Z"}\n```',
            'For a deal flow, use `deal` instead of `contact` and select the Deal record variables. Save and enable each flow.',
            'To stop delivery, disable the flow or remove its webhook action in Salesmate.'
          ].join('\n\n'),
          partialWebhookRegistrationPayload: { secret }
        };
      },
      async finish({ input }) {
        const values = userConfig.safeParse(input.userWebhookRegistrationPayload);
        const generated = secretConfig.safeParse(input.partialWebhookRegistrationPayload);
        const domain = values.success ? normalizeSalesmateDomain(values.data.workspace) : null;
        if (!domain) throw createApiServiceError('Enter your Salesmate workspace subdomain.');
        if (!generated.success)
          throw createApiServiceError(
            'The Salesmate callback secret is missing. Restart setup.'
          );
        return {
          webhookRegistrationPayload: { ...matcher(domain), ...generated.data }
        };
      }
    },
    async process(ctx) {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn(`salesmate_webhook_${reason}`);
        return skipWebhook(`salesmate_webhook_${reason}`, { status, headers });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      if (!timingSafeStringEqual(saved.data.secret, request.headers.get(secretHeader)))
        return skip('secret_invalid', 401);

      let json: unknown;
      try {
        json = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return skip('body_invalid', 400);
      }
      const body = envelope.safeParse(json);
      if (!body.success) return skip('payload_invalid', 400);
      const domain = normalizeSalesmateDomain(body.data.workspace);
      if (!domain || domain !== normalizeSalesmateDomain(saved.data.workspace))
        return skip('workspace_mismatch', 403);
      const route = matcher(domain);
      const module = moduleSchema.safeParse(body.data.module);
      if (!module.success) return skip('event_unsupported', 200);
      const modifiedAt = body.data.modifiedAt;
      const parsedTime =
        typeof modifiedAt === 'number' || millis.safeParse(modifiedAt).success
          ? Number(modifiedAt)
          : Date.parse(modifiedAt);
      if (!Number.isFinite(parsedTime)) return skip('payload_invalid', 400);
      const payload = {
        ...route,
        module: module.data,
        recordId: String(body.data.recordId),
        modifiedAt: new Date(parsedTime).toISOString()
      };
      return {
        events: [{ payload, matchers: [route], idempotencyKey: eventId(payload) }],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async ctx => {
    const domain = resolveSalesmateDomain(ctx);
    return domain ? [matcher(domain)] : [];
  })
  .build();

export const salesmateTriggers = moduleSchema.options.map(module =>
  SlateTrigger.create(spec, {
    key: `${module}_changed`,
    name: module === 'contact' ? 'Contact Changed' : 'Deal Changed'
  })
    .triggerGroup(salesmateRecordEvents)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['recordId', 'module', 'workspace'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return event.success && event.data.module === module;
    })
    .map(async ctx => {
      const { input } = ctx;
      if (input.module !== module || resolveSalesmateDomain(ctx) !== input.workspace)
        throw createApiServiceError('The Salesmate callback does not match this connection.', {
          reason: 'salesmate_callback_connection_mismatch'
        });

      // Salesmate grants record visibility per user, not per workspace. Use the
      // receiving connection to prove it can read this exact record.
      const client = createClient(ctx);
      const response =
        module === 'contact'
          ? await client.getContact(input.recordId)
          : await client.getDeal(input.recordId);
      const body =
        response && typeof response === 'object' && 'Data' in response
          ? response.Data
          : response;
      const found = z
        .object({ id: envelope.shape.recordId, isDeleted: z.boolean().optional() })
        .safeParse(body);
      if (!found.success || found.data.isDeleted || String(found.data.id) !== input.recordId)
        throw createApiServiceError('The Salesmate callback record could not be verified.', {
          reason: 'salesmate_callback_record_unverified'
        });
      return { type: `${module}.changed`, id: eventId(input), output: input };
    })
    .build()
);
