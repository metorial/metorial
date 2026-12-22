import {
  createApiServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const actions = z.enum(['create', 'update', 'destroy']);
const numberId = z.number().int().positive();
const deliveryId = z.string().regex(/^[A-Za-z0-9_-]{1,256}$/);
const signingSecret = z
  .string()
  .regex(/^whsec_[A-Za-z0-9+/]{20,128}={0,2}$/)
  .refine(secret => {
    const key = Buffer.from(secret.slice(6), 'base64');
    return key.length >= 16 && key.length <= 64 && key.toString('base64') === secret.slice(6);
  });
const registration = z.object({
  administratorUserId: numberId.describe(
    'Your administrator user ID from Get Current User. Use the same administrator connection for this callback.'
  ),
  createSecret: signingSecret
    .optional()
    .describe('Signing secret for the Deal Created automation.'),
  updateSecret: signingSecret
    .optional()
    .describe('Signing secret for the Deal Updated automation.'),
  deleteSecret: signingSecret
    .optional()
    .describe('Signing secret for the Deal Deleted automation.')
});
const getSecrets = (saved: z.infer<typeof registration>) => ({
  create: saved.createSecret,
  update: saved.updateSecret,
  destroy: saved.deleteSecret
});
const matcher = (administratorUserId: number) => ({ administratorUserId });
const envelope = z.object({ event_model: z.string().min(1), event_action: z.string().min(1) });
const record = z.object({ id: numberId.optional() }).passthrough();
const changes = z.record(z.string(), z.tuple([z.unknown(), z.unknown()]));
const data = z.object({
  event_model: z.literal('deal'),
  event_action: actions,
  event_model_id: numberId,
  timestamp: z.string().min(1),
  event_data: record.nullish(),
  event_changes: changes.nullish(),
  caused_by_user: z.object({ id: numberId.nullish() }).nullish()
});
const eventSchema = data.extend({ deliveryId });
const outputSchema = z.object({
  dealId: numberId,
  timestamp: z.string(),
  actorId: numberId.nullable(),
  deal: record.nullable(),
  changes: changes.nullable()
});

export const pipelineDealEvents = triggerGroup(spec, {
  key: 'deal_events',
  name: 'Deal Events',
  description:
    'Receive signed Pipeline CRM automations when a deal is created, updated, or deleted.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registration,
      fullConfigSchema: registration,
      async setup({ input }) {
        return {
          webhookSetupDocument: [
            'Use your Pipeline CRM administrator connection and call **Get Current User** to find its user ID.',
            'In Pipeline CRM, go to **Settings → Other → Automations**. Create a **Data changed** automation for Deal and choose Created, Updated, or Deleted.',
            'Add **Call an API** and open its **Request signing** section. Enable signing and copy the signing secret when shown. Restrict signing secrets to this automation.',
            'Repeat in Pipeline CRM for each change you want to monitor. Enter the administrator user ID and each automation’s signing secret in the corresponding setup field. Finish this setup **before saving or testing** the webhook URL in Pipeline CRM.',
            `Use \`${input.webhookUrl}\` as the Call an API URL for each automation. Set the failure email, use Test, then save and activate each automation.`,
            'During rotation, save the new secret before the previous one expires. Disable the automation or remove its action to stop sending events.'
          ].join('\n\n'),
          partialWebhookRegistrationPayload: {}
        };
      },
      async finish({ input }) {
        const parsed = registration.safeParse(input.userWebhookRegistrationPayload);
        if (!parsed.success || !Object.values(getSecrets(parsed.data)).some(Boolean))
          throw createApiServiceError(
            'Enter the Pipeline CRM administrator user ID and at least one valid whsec_ signing secret.'
          );
        return { webhookRegistrationPayload: parsed.data };
      }
    },
    async process(ctx) {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn(`pipeline_crm_webhook_${reason}`);
        return skipWebhook(`pipeline_crm_webhook_${reason}`, { status, headers });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      const secrets = getSecrets(saved.data);
      if (!Object.values(secrets).some(Boolean)) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const message = deliveryId.safeParse(request.headers.get('webhook-id'));
      const timestamp = request.headers.get('webhook-timestamp');
      const signatures = (request.headers.get('webhook-signature') ?? '')
        .trim()
        .split(/\s+/)
        .filter(value => /^v1,[A-Za-z0-9+/]{43}=$/.test(value));
      if (
        !message.success ||
        !timestamp ||
        !/^[1-9]\d{0,14}$/.test(timestamp) ||
        !signatures.length
      )
        return skip('signature_invalid', 401);
      if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300)
        return skip('timestamp_outside_window', 401);

      let raw: Buffer;
      try {
        raw = Buffer.from(await request.arrayBuffer());
      } catch {
        return skip('body_invalid', 400);
      }
      const payload = Buffer.concat([Buffer.from(`${message.data}.${timestamp}.`), raw]);
      const verified = actions.options.filter(action => {
        const key = secrets[action];
        if (!key) return false;
        const secret = Buffer.from(key.slice(6), 'base64');
        return signatures.some(signature =>
          verifyHmacSignature({ secret, payload, signature, digest: 'base64', prefix: 'v1,' })
        );
      });
      if (!verified.length) return skip('signature_invalid', 401);
      let json: unknown;
      try {
        json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('body_invalid', 400);
      }
      const headers = envelope.safeParse(json);
      if (!headers.success) return skip('payload_invalid', 400);
      const action = actions.safeParse(headers.data.event_action);
      if (headers.data.event_model !== 'deal' || !action.success)
        return skip('event_unsupported', 200);
      if (!verified.includes(action.data)) return skip('automation_mismatch', 403);
      const event = data.safeParse(json);
      if (!event.success) return skip('payload_invalid', 400);
      if (
        event.data.event_data?.id !== undefined &&
        event.data.event_model_id !== event.data.event_data.id
      )
        return skip('record_mismatch', 403);
      // The per-automation signing secret binds the sender. The documented
      // payload has an acting user, not an account or receiving user ID.
      return {
        events: [
          {
            payload: { ...event.data, deliveryId: message.data },
            matchers: [matcher(saved.data.administratorUserId)],
            idempotencyKey: message.data
          }
        ],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async ctx => {
    const profile = z
      .object({ id: numberId, is_account_admin: z.boolean() })
      .safeParse(await new Client(ctx.auth).getProfile());
    if (!profile.success)
      throw createApiServiceError('Pipeline CRM returned an invalid user profile.');
    return profile.data.is_account_admin ? [matcher(profile.data.id)] : [];
  })
  .build();

const families = {
  create: ['deal_created', 'Deal Created', 'deal.created'],
  update: ['deal_updated', 'Deal Updated', 'deal.updated'],
  destroy: ['deal_deleted', 'Deal Deleted', 'deal.deleted']
} as const;
export const pipelineDealTriggers = actions.options.map(action => {
  const [key, name, type] = families[action];
  return SlateTrigger.create(spec, { key, name })
    .triggerGroup(pipelineDealEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['dealId', 'actorId'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return event.success && event.data.event_action === action;
    })
    .map(async ({ input }) => ({
      id: input.deliveryId,
      type,
      output: {
        dealId: input.event_model_id,
        timestamp: input.timestamp,
        actorId: input.caused_by_user?.id ?? null,
        deal: input.event_data ?? null,
        changes: input.event_changes ?? null
      }
    }))
    .build();
});
