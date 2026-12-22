import {
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from '@slates/provider';
import { z } from 'zod';
import { quickBooksServiceError } from '../lib/errors';
import { spec } from '../spec';

let environmentSchema = z.enum(['production', 'sandbox']);
let registrationSchema = z.object({
  clientId: z.string().trim().min(1).max(256).describe('Client ID of the Intuit app'),
  environment: environmentSchema.describe('Production or Development in the Intuit dashboard'),
  verifierToken: z
    .string()
    .trim()
    .min(1)
    .max(512)
    .describe('Verifier Token on the Webhooks tab')
});
let occurrenceTime = z.iso.datetime({ offset: true });
let eventSchema = z.object({
  specversion: z.literal('1.0'),
  id: z.string().min(1).max(256),
  type: z.string().min(1),
  time: occurrenceTime,
  intuitentityid: z.string().min(1),
  intuitaccountid: z.string().min(1),
  data: z.record(z.string(), z.unknown()).optional()
});

let families = [
  {
    entity: 'account',
    label: 'Account',
    operations: ['created', 'updated', 'deleted', 'merged']
  },
  {
    entity: 'customer',
    label: 'Customer',
    operations: ['created', 'updated', 'deleted', 'merged']
  },
  { entity: 'invoice', label: 'Invoice', operations: ['created', 'updated', 'deleted'] },
  { entity: 'payment', label: 'Payment', operations: ['created', 'updated', 'deleted'] },
  {
    entity: 'salesreceipt',
    key: 'sales_receipt',
    label: 'Sales Receipt',
    operations: ['created', 'updated', 'deleted']
  }
] as const;
type Operation = (typeof families)[number]['operations'][number];
let eventTypes = (family: (typeof families)[number]) =>
  new Map<string, Operation>(
    family.operations.map(operation => [`qbo.${family.entity}.${operation}.v1`, operation])
  );
let supported = new Set(families.flatMap(family => [...eventTypes(family).keys()]));
let matcher = (
  clientId: string,
  environment: z.infer<typeof environmentSchema>,
  realmId: string
) => ({
  clientId,
  environment,
  realmId
});

export let accountingEvents = triggerGroup(spec, {
  key: 'accounting_events',
  name: 'Accounting Events',
  description: 'Watch records change in a connected QuickBooks Online company.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registrationSchema,
      fullConfigSchema: registrationSchema,
      setup: async ctx => ({
        partialWebhookRegistrationPayload: {},
        webhookSetupDocument: [
          '1. In Intuit My Hub → App dashboard, open the OAuth app and copy its Client ID for the environment you are setting up.',
          '2. Open Webhooks → Production or Development. Copy the Verifier Token for that environment. If the dashboard only exposes it after saving an endpoint, first save a temporary HTTPS endpoint you control.',
          '3. Save the Client ID, environment, and Verifier Token here **before** pointing Intuit at the URL below. The URL rejects requests until setup is complete.',
          `4. In the same Intuit app and environment, use this Endpoint URL: \`${ctx.input.webhookUrl}\`. Select the CloudEvents payload format if offered.`,
          '5. Enable Create, Update, and Delete for Account, Customer, Invoice, Payment, and SalesReceipt. Enable Merge for Account and Customer. Save the configuration.',
          '6. Connect the QuickBooks company through the same OAuth app and environment. Remove or disable this endpoint in Intuit when you no longer need it.'
        ].join('\n')
      }),
      finish: async ctx => {
        let parsed = registrationSchema.safeParse({
          ...ctx.input.partialWebhookRegistrationPayload,
          ...ctx.input.userWebhookRegistrationPayload
        });
        if (!parsed.success) {
          throw quickBooksServiceError(
            'Provide the Intuit Client ID, environment, and webhook Verifier Token.'
          );
        }
        return { webhookRegistrationPayload: parsed.data };
      }
    },
    process: async ctx => {
      let reject = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn({ message: reason });
        return skipWebhook(reason, { status, headers, body: '' });
      };
      let setup = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!setup.success) return reject('quickbooks_webhook_registration_invalid', 500);
      let request = ctx.input.request;
      if (request.method !== 'POST') {
        return reject('quickbooks_webhook_method_invalid', 405, { Allow: 'POST' });
      }
      let signature = request.headers.get('intuit-signature');
      if (!signature || !/^[A-Za-z0-9+/]{43}=$/.test(signature)) {
        return reject('quickbooks_webhook_signature_invalid', 401);
      }
      let raw = new Uint8Array(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: setup.data.verifierToken,
          payload: raw,
          signature,
          digest: 'base64'
        })
      ) {
        return reject('quickbooks_webhook_signature_invalid', 401);
      }
      // Intuit signs only the body. The environment's app-specific key authenticates
      // the app; `source` is opaque. The signed occurrence time isn't a delivery
      // timestamp, so a short freshness window would reject legitimate retries.
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return reject('quickbooks_webhook_body_invalid', 400);
      }
      let envelope = z.array(eventSchema).safeParse(body);
      if (!envelope.success) return reject('quickbooks_webhook_envelope_invalid', 400);
      let accepted = new Map<
        string,
        {
          payload: z.infer<typeof eventSchema>;
          idempotencyKey: string;
          matchers: ReturnType<typeof matcher>[];
        }
      >();
      for (let payload of envelope.data) {
        if (!supported.has(payload.type)) continue;
        let idempotencyKey = payload.id;
        accepted.set(idempotencyKey, {
          payload,
          idempotencyKey,
          matchers: [
            matcher(setup.data.clientId, setup.data.environment, payload.intuitaccountid)
          ]
        });
      }
      if (!accepted.size) {
        ctx.info({ message: 'quickbooks_webhook_unsupported_event' });
        return skipWebhook('quickbooks_webhook_unsupported_event', { status: 200, body: '' });
      }
      return { events: [...accepted.values()], response: { status: 200, body: '' } };
    }
  })
  .routingMatchers(async ctx =>
    ctx.auth.clientId && ctx.auth.realmId
      ? [matcher(ctx.auth.clientId, ctx.auth.environment, ctx.auth.realmId)]
      : []
  )
  .build();

let outputSchema = z.object({
  eventId: z.string(),
  realmId: z.string(),
  entityId: z.string(),
  entity: z.enum(['account', 'customer', 'invoice', 'payment', 'salesreceipt']),
  operation: z.enum(['created', 'updated', 'deleted', 'merged']),
  occurredAt: occurrenceTime,
  data: eventSchema.shape.data
});

export let triggers = families.map(family => {
  let types = eventTypes(family);
  return SlateTrigger.create(spec, {
    key: `${'key' in family ? family.key : family.entity}_changed`,
    name: `${family.label} Changed`,
    description: `Receive changes (${family.operations.join(', ')}) to a QuickBooks ${family.label.toLowerCase()}.`
  })
    .triggerGroup(accountingEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['realmId', 'entityId', 'operation'])
    .matches(payload => {
      let parsed = eventSchema.safeParse(payload);
      return parsed.success && types.has(parsed.data.type);
    })
    .map(async ctx => {
      let operation = types.get(ctx.input.type);
      if (!operation || ctx.input.intuitaccountid !== ctx.auth.realmId) {
        throw quickBooksServiceError(
          'The QuickBooks event does not match the connected company or trigger.'
        );
      }
      return {
        type: ctx.input.type,
        id: ctx.input.id,
        output: {
          eventId: ctx.input.id,
          realmId: ctx.input.intuitaccountid,
          entityId: ctx.input.intuitentityid,
          entity: family.entity,
          operation,
          occurredAt: ctx.input.time,
          data: ctx.input.data
        }
      };
    })
    .build();
});
