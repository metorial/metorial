import { randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { type Client, type ClientConfig, createClient } from '../lib/client';
import { spec } from '../spec';

const doctype = 'Sales Invoice';
const eventNames = {
  after_insert: 'created',
  on_submit: 'submitted',
  on_cancel: 'cancelled'
} as const;
const eventSchema = z.enum(['after_insert', 'on_submit', 'on_cancel']);
type DocEvent = z.infer<typeof eventSchema>;
const httpsUrl = z
  .string()
  .url()
  .refine(value => {
    if (!URL.canParse(value)) return false;
    let url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.hash;
  });
const siteSchema = httpsUrl.refine(value => URL.canParse(value) && !new URL(value).search);
const targetSchema = z.object({ site: siteSchema, event: eventSchema });
const registrationSchema = targetSchema.extend({
  hook: z.string().regex(/^sales-invoice-[a-f0-9]{32}$/),
  secret: z.string().regex(/^[a-f0-9]{64}$/),
  url: httpsUrl
});
const payloadSchema = z.object({
  hook: registrationSchema.shape.hook,
  doctype: z.literal(doctype),
  event: eventSchema,
  id: z
    .string()
    .min(1)
    .refine(value => value !== '.' && value !== '..'),
  modified: z.string().min(1),
  sentAt: z.string().datetime({ offset: true }),
  status: z.union([z.literal(0), z.literal(1), z.literal(2)])
});
const incomingSchema = payloadSchema.extend({ event: z.string().min(1) });
type Registration = z.infer<typeof registrationSchema>;
type Target = z.infer<typeof targetSchema>;

const identify = (target: Target) => JSON.stringify([target.site, doctype, target.event]);
const siteFor = (auth: ClientConfig, config: Record<string, unknown>) => {
  let site = auth.siteUrl ?? config.siteUrl;
  return new URL(
    parseWithServiceError(siteSchema, site, 'Connect to ERPNext using an HTTPS site URL.')
  ).href.replace(/\/+$/, '');
};
const parseRegistration = (value: unknown) =>
  parseWithServiceError(
    registrationSchema,
    value,
    'Invalid saved ERPNext webhook registration.'
  );

const eventId = (payload: z.infer<typeof payloadSchema>) =>
  JSON.stringify([payload.event, payload.id, payload.modified]);

// Frappe renders this JSON once before signing and reuses the body on delivery retries.
const makeTemplate = (registration: Registration) =>
  `{"hook":${JSON.stringify(registration.hook)},"doctype":{{ doc.doctype | tojson }},"event":${JSON.stringify(registration.event)},"id":{{ doc.name | tojson }},"modified":{{ doc.modified | tojson }},"sentAt":"{{ utils.get_datetime_in_timezone('UTC').isoformat() }}","status":{{ doc.docstatus | int }}}`;

const confirmAbsent = async (client: Client, hook: string, originalError: unknown) => {
  let rows = await client.listDocuments({
    doctype: 'Webhook',
    fields: ['name'],
    filters: [['name', '=', hook]],
    limitPageLength: 1
  });
  if (!Array.isArray(rows) || rows.length !== 0) throw originalError;
};

const removeHook = async (client: Client, hook: string) => {
  try {
    await client.deleteWebhook(hook);
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;
    await confirmAbsent(client, hook, error);
  }
};

export const salesInvoiceEvents = triggerGroup(spec, {
  key: 'sales_invoice_events',
  name: 'Sales Invoice Events',
  description: 'Sales invoice creation, submission, and cancellation on your ERPNext site.',
  eventSchema: payloadSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken != null) {
          throw createApiServiceError(
            'ERPNext sales invoice targets do not support page tokens.'
          );
        }
        let site = siteFor(ctx.auth, ctx.config);
        let client = createClient(ctx);
        try {
          for (let resource of ['Webhook', doctype]) {
            await client.listDocuments({
              doctype: resource,
              fields: ['name'],
              limitPageLength: 1
            });
          }
        } catch (error) {
          if ([403, 404].includes(getUpstreamErrorStatus(error) ?? 0)) {
            return { targets: [], nextPageToken: null };
          }
          throw error;
        }
        return {
          targets: eventSchema.options.map(event => ({
            webhookTargetIdentifier: identify({ site, event }),
            name: `Sales Invoice: ${eventNames[event]}`,
            metadata: { doctype, event },
            webhookTargetPayload: { site, event },
            targetOwnership: 'single_user' as const
          })),
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        let target = parseWithServiceError(
          targetSchema,
          ctx.input.webhookTargetPayload,
          'Invalid ERPNext sales invoice target.'
        );
        if (
          target.site !== siteFor(ctx.auth, ctx.config) ||
          identify(target) !== ctx.input.webhookTargetIdentifier
        ) {
          throw createApiServiceError(
            'The selected ERPNext sales invoice target has changed.'
          );
        }
        let registration: Registration = {
          ...target,
          url: parseWithServiceError(
            httpsUrl,
            ctx.input.webhookUrl,
            'ERPNext requires an HTTPS callback URL.'
          ),
          secret: randomBytes(32).toString('hex'),
          hook: `sales-invoice-${randomBytes(16).toString('hex')}`
        };
        let template = makeTemplate(registration);
        let client = createClient(ctx);
        let created = await client.createDocument('Webhook', {
          name: registration.hook,
          webhook_doctype: doctype,
          webhook_docevent: target.event,
          request_url: registration.url,
          request_method: 'POST',
          request_structure: 'JSON',
          webhook_headers: [{ key: 'Content-Type', value: 'application/json' }],
          webhook_json: template,
          enabled: 1,
          enable_security: 1,
          webhook_secret: registration.secret
        });
        if (
          created?.name !== registration.hook ||
          created.webhook_doctype !== doctype ||
          created.webhook_docevent !== target.event ||
          created.request_url !== registration.url ||
          created.request_method !== 'POST' ||
          created.request_structure !== 'JSON' ||
          created.webhook_json !== template ||
          Number(created.enabled) !== 1 ||
          Number(created.enable_security) !== 1 ||
          !Array.isArray(created.webhook_headers) ||
          !created.webhook_headers.some(
            header => header?.key === 'Content-Type' && header.value === 'application/json'
          )
        ) {
          // A server-side rename is ours only when the returned template still
          // contains the unique identifier we supplied in the create request.
          let name =
            created?.webhook_json === template &&
            typeof created.name === 'string' &&
            created.name &&
            !['.', '..'].includes(created.name)
              ? created.name
              : registration.hook;
          await removeHook(client, name);
          throw createApiServiceError('ERPNext returned an unexpected webhook configuration.');
        }
        return {
          webhookRegistrationIdentifier: registration.hook,
          webhookRegistrationPayload: registration
        };
      },
      webhookUnregister: async ctx => {
        let saved = parseRegistration(ctx.input.webhookRegistrationPayload);
        if (saved.site !== siteFor(ctx.auth, ctx.config)) {
          throw createApiServiceError(
            'The current ERPNext connection does not match the saved webhook site.'
          );
        }
        let client = createClient(ctx);
        let hook: Awaited<ReturnType<Client['getDocument']>>;
        try {
          hook = await client.getDocument('Webhook', saved.hook);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
          await confirmAbsent(client, saved.hook, error);
          return;
        }
        if (
          hook?.name !== saved.hook ||
          hook.request_url !== saved.url ||
          hook.webhook_docevent !== saved.event ||
          hook.webhook_doctype !== doctype
        ) {
          throw createApiServiceError(
            'The saved ERPNext webhook no longer matches the provider record.'
          );
        }
        await removeHook(client, saved.hook);
      }
    },
    process: async ctx => {
      let reject = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn(`ERPNext webhook ignored: ${reason}`);
        return skipWebhook(`erpnext_webhook_${reason}`, { status, headers, body: '' });
      };
      let saved = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('invalid_registration', 500);
      let request = ctx.input.request;
      if (request.method !== 'POST')
        return reject('method_not_allowed', 405, { Allow: 'POST' });
      let signature = request.headers.get('x-frappe-webhook-signature');
      if (!signature || !/^[A-Za-z0-9+/]{43}=$/.test(signature))
        return reject('invalid_signature', 401);
      let body = new Uint8Array(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: saved.data.secret,
          signature,
          payload: body,
          digest: 'base64'
        })
      ) {
        return reject('invalid_signature', 401);
      }
      let decoded: unknown;
      try {
        decoded = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
      } catch {
        return reject('invalid_json', 400);
      }
      let rawEvent = incomingSchema.safeParse(decoded);
      if (!rawEvent.success) return reject('invalid_payload', 400);
      if (rawEvent.data.hook !== saved.data.hook) return reject('registration_mismatch', 403);
      if (Math.abs(Date.now() - Date.parse(rawEvent.data.sentAt)) > 300_000) {
        return reject('stale_timestamp', 401);
      }
      let event = eventSchema.safeParse(rawEvent.data.event);
      if (!event.success) return reject('unsupported_event', 200);
      if (event.data !== saved.data.event) return reject('registration_mismatch', 403);
      let payload = { ...rawEvent.data, event: event.data };
      return {
        events: [{ payload, matchers: [], idempotencyKey: eventId(payload) }],
        response: { status: 200, body: '' }
      };
    }
  })
  // The runtime routes automatic hooks through their target subscriptions.
  .routingMatchers(async () => [])
  .build();

const invoiceTrigger = (event: DocEvent, name: string) =>
  SlateTrigger.create(spec, { key: `sales_invoice_${eventNames[event]}`, name })
    .triggerGroup(salesInvoiceEvents)
    .input(payloadSchema)
    .output(
      z.object({
        invoiceId: z.string(),
        modifiedAt: z.string(),
        documentStatus: payloadSchema.shape.status
      })
    )
    .eventAttributes(['invoiceId', 'documentStatus'])
    .matches(payload => payloadSchema.safeParse(payload).data?.event === event)
    .map(async ctx => {
      // Frappe dispatches site-wide. Only the receiving connection's exact
      // document read checks row-level restrictions such as company access.
      const invoice = await createClient(ctx).getDocument(doctype, ctx.input.id, [
        'name',
        'doctype'
      ]);
      if (invoice?.name !== ctx.input.id || invoice.doctype !== doctype) {
        throw createApiServiceError('ERPNext did not confirm access to this sales invoice.');
      }
      return {
        type: `sales_invoice.${eventNames[event]}`,
        id: eventId(ctx.input),
        output: {
          invoiceId: ctx.input.id,
          modifiedAt: ctx.input.modified,
          documentStatus: ctx.input.status
        }
      };
    })
    .build();

export const salesInvoiceCreated = invoiceTrigger('after_insert', 'Sales Invoice Created');
export const salesInvoiceSubmitted = invoiceTrigger('on_submit', 'Sales Invoice Submitted');
export const salesInvoiceCancelled = invoiceTrigger('on_cancel', 'Sales Invoice Cancelled');
