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
import { Client } from '../lib/client';
import { spec } from '../spec';

const families = [
  [
    'move_in_activity',
    'Move-in Activity',
    [
      'job.unit_moveIn.create.started',
      'job.unit_moveIn.started',
      'job.unit_moveIn.created',
      'job.unit_moveIn.completed',
      'job.unit_moveIn.cancelled'
    ]
  ],
  [
    'move_out_activity',
    'Move-out Activity',
    ['job.unit_moveOut.created', 'job.unit_moveOut.completed', 'job.unit_moveOut.cancelled']
  ],
  [
    'valet_activity',
    'Valet Activity',
    [
      'items.updated',
      'job.valetOrder.submitted',
      'job.valetOrder.created',
      'job.valetOrder.started',
      'job.valetOrder.completed',
      'job.valetOrder.cancelled'
    ]
  ],
  [
    'unit_activity',
    'Unit Activity',
    [
      'unit.reserved',
      'unit.occupied',
      'unit.blocked',
      'unit.unassigned',
      'unit.unblocked',
      'unit.archived'
    ]
  ],
  [
    'rental_activity',
    'Rental Activity',
    [
      'job.unit_transfer.completed',
      'unitRental.markOverdue',
      'unitRental.unmarkOverdue',
      'unitRental.updated',
      'job.unitRental_updatePrice.notified',
      'job.unitRental_updatePrice.completed'
    ]
  ],
  [
    'invoice_activity',
    'Invoice Activity',
    [
      'unitRental.invoice.created',
      'valet.invoice.created',
      'invoice.state.updated',
      'invoice.payments.updated',
      'invoice.deleted',
      'invoice.created',
      'job.invoice_reminder.sent'
    ]
  ],
  ['user_activity', 'User Activity', ['user.created', 'user.updated', 'user.billing.updated']],
  ['lead_created', 'Lead Created', ['job.lead.created']]
] as const;
const eventType = z.enum(families.flatMap(([, , types]) => [...types]));
const businessCode = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
const signingSecret = z.string().trim().min(1).max(512);
const config = z.object({
  businessCode: businessCode.describe(
    'Business code (the subdomain of your Storeganise portal).'
  ),
  signingSecret: signingSecret.describe(
    'Secret of this webhook, from its entry in `webhooks` in the Admin Settings API response.'
  )
});
// Each configured webhook has its own secret.
// https://help.storeganise.dev/article/19-webhooks (settings response screenshot)
const webhookSettings = z.array(z.object({ secret: signingSecret.nullish() })).nullish();
const data = z.record(z.string(), z.unknown());
const id = z.string().min(1).max(128);
const timestamp = z.iso.datetime({ offset: true });
const envelope = z.object({ id, created: timestamp, type: z.string().min(1), data });
const output = z.object({
  eventId: id,
  eventType,
  businessCode,
  createdAt: timestamp,
  data
});
const matcher = (businessCode: string, secret: string) => ({
  businessCode,
  signingIdentity: createHash('sha256').update(secret).digest('hex')
});
// Storeganise publishes an event creation timestamp, not a per-attempt timestamp.
// Leave room for both documented retries plus receiver queuing without accepting
// indefinitely old signed bodies. Storeganise does not publish retry spacing.
const replayWindowMs = 24 * 60 * 60 * 1000;
const allowedClockSkewMs = 5 * 60 * 1000;

export const activity = triggerGroup(spec, {
  key: 'activity',
  name: 'Storeganise Activity',
  eventSchema: output
})
  .routingMatchers(async ({ auth, config }) => {
    const subdomain = parseWithServiceError(
      businessCode,
      config.subdomain,
      'Enter a Storeganise business code.'
    );
    const settings = await new Client({ token: auth.token, subdomain }).getSettings('*');
    const unavailable =
      'Add the webhook in Storeganise and use an API key that can read the business webhook signing settings.';
    const webhooks = parseWithServiceError(webhookSettings, settings?.webhooks, unavailable);
    const secrets = new Set(webhooks?.flatMap(({ secret }) => (secret ? [secret] : [])));
    if (!secrets.size) throw createApiServiceError(unavailable);
    return [...secrets].map(secret => matcher(subdomain, secret));
  })
  .webhook({
    manualRegistration: {
      userConfigSchema: config,
      fullConfigSchema: config,
      async setup({ input: { webhookUrl } }) {
        return {
          webhookSetupDocument: [
            `As a manager, open **Main Settings → Developer → Webhooks**, add a webhook, and enter \`${webhookUrl}\`.`,
            'Choose the desired notification events and add an alert email address. Do not select billing or add-on validation request hooks.',
            'Read the new webhook’s secret from the Admin Settings API response (`GET /api/v1/admin/settings?include=*`): copy `secret` from the entry in `webhooks` with the URL above. The connected API key must have access to those settings.',
            'Enter the business code and that secret here right away. The URL rejects deliveries until setup is complete, and Storeganise marks the related job as failed if its retries also fail. Remove the webhook in Storeganise when you stop using it.'
          ].join('\n\n'),
          partialWebhookRegistrationPayload: {}
        };
      },
      async finish({ input }) {
        return {
          webhookRegistrationPayload: parseWithServiceError(
            config,
            input.userWebhookRegistrationPayload,
            'Enter a valid Storeganise business code and webhook signing secret.'
          )
        };
      }
    },
    async process(ctx) {
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `storeganise_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers });
      };
      const saved = config.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('invalid_registration', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST') return reject('invalid_method', 405, { Allow: 'POST' });
      const signature = request.headers.get('sg-signature');
      if (!signature || !/^[A-Za-z0-9+/]{43}=$/.test(signature))
        return reject('invalid_signature', 401);
      const bytes = new Uint8Array(await request.arrayBuffer());
      const { signingSecret: secret, businessCode: business } = saved.data;
      if (!verifyHmacSignature({ secret, signature, digest: 'base64', payload: bytes })) {
        return reject('invalid_signature', 401);
      }
      let raw: unknown;
      try {
        raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      } catch {
        return reject('invalid_json', 400);
      }
      const body = envelope.safeParse(raw);
      if (!body.success) return reject('invalid_payload', 400);
      const age = Date.now() - Date.parse(body.data.created);
      if (age < -allowedClockSkewMs || age > replayWindowMs)
        return reject('invalid_timestamp', 401);
      const type = eventType.safeParse(body.data.type);
      if (!type.success) return reject('unsupported_event', 200);
      // The signed provider envelope has no business identifier. The business
      // signing secret binds the sender and is independently read for routing.
      const payload = {
        eventId: body.data.id,
        eventType: type.data,
        businessCode: business,
        createdAt: body.data.created,
        data: body.data.data
      };
      return {
        events: [
          { payload, idempotencyKey: payload.eventId, matchers: [matcher(business, secret)] }
        ],
        response: { status: 200 }
      };
    }
  })
  .build();

export const activityTriggers = families.map(([key, name, types]) => {
  const family = output.extend({ eventType: z.enum(types) });
  return SlateTrigger.create(spec, { key, name })
    .triggerGroup(activity)
    .input(family)
    .output(family)
    .eventAttributes(['businessCode', 'eventType'])
    .matches(payload => family.safeParse(payload).success)
    .map(async ({ input }) => ({ type: input.eventType, id: input.eventId, output: input }))
    .build();
});
