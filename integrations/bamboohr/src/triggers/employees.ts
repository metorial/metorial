import {
  getUpstreamErrorStatus,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { clientFor } from '../lib/client';
import { type BambooAuth, domain, invalid, isApiKeyAuth, unexpected } from '../lib/contracts';
import { spec } from '../spec';

const types = ['employee.created', 'employee.deleted'] as const;
const id = z.string().regex(/^[1-9]\d*$/);
const apiId = z.union([id, z.number().int().positive()]).transform(String);
const company = z.object({ domain: z.string().min(1) });
const target = z.object({
  companyDomain: z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/)
});
const callbackUrl = z.url({ protocol: /^https$/ });
const signingKey = z.string().refine(value => value.trim().length > 0);
const saved = target.extend({
  hookId: id,
  url: callbackUrl,
  privateKey: signingKey
});
const hook = z.object({
  id: apiId,
  url: z.string(),
  format: z.literal('json'),
  events: z.array(z.string())
});
const envelope = z.object({
  type: z.string().min(1),
  timestamp: z.string().min(1),
  data: z.object({ companyId: id })
});
const eventSchema = envelope.extend({
  type: z.enum(types),
  timestamp: z
    .string()
    .refine(
      value =>
        /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:?\d\d)$/.test(value) &&
        Number.isFinite(Date.parse(value))
    ),
  data: z.object({ companyId: id, employeeId: id })
});
const outputSchema = eventSchema.shape.data.extend({ timestamp: eventSchema.shape.timestamp });
const identifier = (value: z.infer<typeof target>) => value.companyDomain;
const eventId = (value: z.infer<typeof eventSchema>) =>
  `${value.data.companyId}:${value.type}:${value.data.employeeId}:${new Date(value.timestamp).toISOString()}`;
const account = async (ctx: { auth: BambooAuth }) => {
  const client = clientFor(ctx);
  const identity = company.safeParse(await client.getWebhookCompany());
  if (!identity.success) return unexpected();
  const companyDomain = domain(identity.data.domain);
  if (companyDomain !== domain(ctx.auth.companyDomain))
    return invalid('The BambooHR company changed.');
  return { client, value: { companyDomain } };
};
const checkHook = (raw: unknown, hookId: string, url: string) => {
  const parsed = hook.safeParse(raw);
  if (
    !parsed.success ||
    parsed.data.id !== hookId ||
    parsed.data.url !== url ||
    parsed.data.events.length !== types.length ||
    !types.every(type => parsed.data.events.includes(type))
  )
    unexpected();
};

export const employeeEvents = triggerGroup(spec, {
  key: 'employees',
  name: 'Employee Records',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken != null)
          return invalid('BambooHR has only one connected company.');
        if (!isApiKeyAuth(ctx.auth)) return { targets: [], nextPageToken: null };
        try {
          const { client, value } = await account(ctx);
          const listed = z
            .object({ webhooks: z.array(z.object({ id: apiId })) })
            .safeParse(await client.listWebhooks());
          if (!listed.success) return unexpected();
          return {
            targets: [
              {
                name: value.companyDomain,
                webhookTargetIdentifier: identifier(value),
                webhookTargetPayload: value,
                metadata: value,
                targetOwnership: 'single_user'
              }
            ],
            nextPageToken: null
          };
        } catch (error) {
          if ([403, 404].includes(getUpstreamErrorStatus(error) ?? 0))
            return { targets: [], nextPageToken: null };
          throw error;
        }
      },
      webhookRegister: async ctx => {
        if (!isApiKeyAuth(ctx.auth))
          return invalid('BambooHR employee events require an API-key connection.');
        const selected = target.safeParse(ctx.input.webhookTargetPayload);
        const url = callbackUrl.safeParse(ctx.input.webhookUrl);
        if (
          !selected.success ||
          !url.success ||
          identifier(selected.data) !== ctx.input.webhookTargetIdentifier
        )
          return invalid('BambooHR needs a valid company and HTTPS callback URL.');
        const { client, value } = await account(ctx);
        if (identifier(value) !== identifier(selected.data))
          return invalid('The BambooHR company changed.');
        const configuration = {
          name: 'Employee record events',
          url: url.data,
          format: 'json',
          events: [...types]
        };
        const receipt = z
          .object({ id: apiId, privateKey: z.unknown() })
          .safeParse(await client.createWebhook(configuration));
        if (!receipt.success) return unexpected();
        const { id: hookId, privateKey } = receipt.data;
        try {
          const key = signingKey.safeParse(privateKey);
          if (!key.success) return unexpected();
          checkHook(await client.getWebhook(hookId), hookId, url.data);
          return {
            webhookRegistrationIdentifier: hookId,
            webhookRegistrationPayload: {
              ...value,
              hookId,
              url: url.data,
              privateKey: key.data
            }
          };
        } catch (error) {
          await client.deleteWebhook(hookId);
          throw error;
        }
      },
      webhookUnregister: async ctx => {
        const registration = saved.safeParse(ctx.input.webhookRegistrationPayload);
        if (
          !registration.success ||
          (ctx.input.webhookRegistrationIdentifier &&
            ctx.input.webhookRegistrationIdentifier !== registration.data.hookId)
        )
          return invalid('The saved BambooHR webhook is invalid.');
        if (!isApiKeyAuth(ctx.auth))
          return invalid('Use the BambooHR API key that created the webhook.');
        const { client, value } = await account(ctx);
        if (identifier(value) !== identifier(registration.data))
          return invalid('The BambooHR company changed.');
        try {
          const current = hook.safeParse(await client.getWebhook(registration.data.hookId));
          if (
            !current.success ||
            current.data.id !== registration.data.hookId ||
            current.data.url !== registration.data.url
          )
            return unexpected();
          await client.deleteWebhook(registration.data.hookId);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
          const list = z
            .object({ webhooks: z.array(z.object({ id: apiId })) })
            .safeParse(await client.listWebhooks());
          if (
            !list.success ||
            list.data.webhooks.some(item => item.id === registration.data.hookId)
          )
            throw error;
        }
      }
    },
    process: async ctx => {
      const { request } = ctx.input;
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `bamboohr_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const registration = saved.safeParse(ctx.input.webhookRegistrationPayload);
      if (!registration.success) return reject('invalid_registration', 500);
      if (request.method !== 'POST')
        return reject('method_not_allowed', 405, { Allow: 'POST' });
      const timestamp = request.headers.get('x-bamboohr-timestamp');
      const signature = request.headers.get('x-bamboohr-signature');
      if (!timestamp || !signature || !/^[0-9a-f]{64}$/.test(signature))
        return reject('signature_invalid', 401);
      const sentAt = /^\d{10}$/.test(timestamp)
        ? Number(timestamp) * 1000
        : /^\d{13}$/.test(timestamp)
          ? Number(timestamp)
          : eventSchema.shape.timestamp.safeParse(timestamp).success
            ? Date.parse(timestamp)
            : Number.NaN;
      if (!Number.isFinite(sentAt)) return reject('signature_invalid', 401);
      const now = Date.now();
      // Allow the provider's full retry schedule (up to ~78 minutes).
      if (sentAt < now - 90 * 60_000 || sentAt > now + 5 * 60_000)
        return reject('stale_timestamp', 401);
      const body = Buffer.from(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: registration.data.privateKey,
          payload: Buffer.concat([body, Buffer.from(timestamp)]),
          signature,
          digest: 'hex'
        })
      )
        return reject('signature_invalid', 401);
      let raw: unknown;
      try {
        raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
      } catch {
        return reject('invalid_json', 400);
      }
      const received = envelope.safeParse(raw);
      if (!received.success) return reject('invalid_payload', 400);
      // The HMAC above verifies the key issued for the read-back hook on the
      // saved company subdomain. BambooHR documents no signed delivery hook ID,
      // and the company API only returns the subdomain, not data.companyId.
      if (!types.some(type => type === received.data.type))
        return reject('unsupported_event', 200);
      const event = eventSchema.safeParse(raw);
      if (!event.success) return reject('invalid_payload', 400);
      return {
        events: [{ payload: event.data, matchers: [], idempotencyKey: eventId(event.data) }],
        response: { status: 200, body: '' }
      };
    }
  })
  // Automatic groups are routed by target subscription.
  .routingMatchers(async () => [])
  .build();

function trigger(
  key: 'employee_created' | 'employee_deleted',
  name: string,
  type: (typeof types)[number]
) {
  return SlateTrigger.create(spec, { key, name })
    .triggerGroup(employeeEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['employeeId', 'companyId'])
    .matches(payload => {
      const result = eventSchema.safeParse(payload);
      return result.success && result.data.type === type;
    })
    .map(async ({ input }) => ({
      type: input.type,
      id: eventId(input),
      output: { ...input.data, timestamp: input.timestamp }
    }))
    .build();
}

export const employeeCreated = trigger(
  'employee_created',
  'Employee Record Created',
  'employee.created'
);
export const employeeDeleted = trigger(
  'employee_deleted',
  'Employee Record Deleted',
  'employee.deleted'
);
