import { createHash, randomBytes } from 'node:crypto';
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
import { Client } from '../lib/client';
import { spec } from '../spec';

const types = [
  'person_created',
  'person_updated',
  'person_deleted',
  'task_completed'
] as const;
const eventType = z.enum(types);
type EventType = z.infer<typeof eventType>;
const eventNames: Record<EventType, string> = {
  person_created: 'Person Created',
  person_updated: 'Person Updated',
  person_deleted: 'Person Deleted',
  task_completed: 'Task Completed'
};
const id = z.number().int().positive();
const target = z.object({ teamId: id, eventType });
const secret = z.string().regex(/^[a-f0-9]{64}$/);
const registration = target.extend({
  subscriptionId: id,
  secret,
  oauthClientId: z.string().min(1).optional()
});
const subscription = z.object({
  id,
  tenant_id: id,
  callback_url: z.string(),
  callback_token: secret,
  enabled: z.literal(true),
  event_type: eventType
});
const link = z.object({ id }).nullish();
const resource = z.object({
  id,
  first_name: z.string().nullish(),
  last_name: z.string().nullish(),
  email_address: z.string().nullish(),
  created_at: z.string().nullish(),
  updated_at: z.string().nullish(),
  completed_at: z.string().nullish(),
  account: link,
  person: link,
  cadence: link
});
const eventSchema = z.object({
  eventType,
  eventId: z.string().min(1),
  teamId: id,
  resource
});
const output = z.object({
  eventId: z.string(),
  teamId: id,
  resourceId: id,
  accountId: id.optional(),
  personId: id.optional(),
  cadenceId: id.optional(),
  resource
});
const identifier = (value: z.infer<typeof target>) => `${value.teamId}:${value.eventType}`;
const payloadValue = (raw: unknown) => {
  const wrapped = z.object({ data: z.unknown() }).safeParse(raw);
  return wrapped.success && wrapped.data.data !== undefined ? wrapped.data.data : raw;
};
const requireTeam = async (client: Client, value: z.infer<typeof target>) => {
  if ((await client.getWebhookTeam()).id !== value.teamId)
    throw createApiServiceError('The Salesloft credential belongs to a different team.');
};
const listedHook = z.object({
  id,
  tenant_id: id.optional(),
  event_type: z.string().optional(),
  callback_url: z.string().optional(),
  callback_token: z.string().optional()
});
const hookList = z.array(listedHook);
// The endpoint documents an unpaginated array; Salesloft's general response
// format also uses a data envelope. A continuation would not prove absence.
const listSubscriptions = async (client: Client) => {
  const result = parseWithServiceError(
    z.union([
      hookList,
      z.object({
        data: hookList,
        metadata: z.object({ paging: z.object({ next_page: z.null() }).optional() }).optional()
      })
    ]),
    await client.listWebhooks(),
    'Salesloft returned an invalid webhook subscription list.'
  );
  return Array.isArray(result) ? result : result.data;
};
const removeSubscription = async (
  client: Client,
  subscriptionId: number,
  teamId: number,
  sameApp: boolean
) => {
  try {
    await client.deleteWebhook(subscriptionId);
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404 || !sameApp) throw error;
    const hooks = await listSubscriptions(client);
    if (
      hooks.some(
        item =>
          item.id === subscriptionId ||
          (item.tenant_id !== undefined && item.tenant_id !== teamId)
      )
    )
      throw error;
  }
};
const rollbackCreate = async (
  client: Client,
  value: z.infer<typeof target>,
  webhookUrl: string,
  callbackToken: string,
  raw?: unknown
) => {
  const returned = listedHook.safeParse(raw);
  if (returned.success && returned.data.callback_token === callbackToken) {
    // The successful POST echoed this attempt's token, even if other settings differ.
    await removeSubscription(client, returned.data.id, value.teamId, true);
    return;
  }
  const candidates = (await listSubscriptions(client)).filter(
    item =>
      item.tenant_id === value.teamId &&
      item.event_type === value.eventType &&
      item.callback_url === webhookUrl &&
      item.callback_token === callbackToken
  );
  if (candidates.length === 1 && candidates[0])
    await removeSubscription(client, candidates[0].id, value.teamId, true);
};

export const salesEvents = triggerGroup(spec, {
  key: 'sales_events',
  name: 'Person and Task Events',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw createApiServiceError(
            'Salesloft webhook discovery does not accept a page token.'
          );
        try {
          const team = await new Client({ token: ctx.auth.token }).getWebhookTeam();
          return {
            targets: types.map(eventType => {
              const payload = { teamId: team.id, eventType };
              return {
                webhookTargetIdentifier: identifier(payload),
                webhookTargetPayload: payload,
                name: `${team.name || 'Salesloft Team'} — ${eventNames[eventType]}`,
                metadata: payload,
                // Salesloft subscriptions can only return records the authorizing user may see.
                targetOwnership: 'single_user' as const
              };
            }),
            nextPageToken: null
          };
        } catch (error) {
          if (![403, 404].includes(getUpstreamErrorStatus(error) ?? 0)) throw error;
          return { targets: [], nextPageToken: null, isPartial: true };
        }
      },
      webhookRegister: async ctx => {
        const { webhookTargetIdentifier, webhookUrl } = ctx.input;
        const value = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Salesloft webhook target.'
        );
        if (identifier(value) !== webhookTargetIdentifier)
          throw createApiServiceError('The Salesloft webhook target changed.');
        if (
          !webhookUrl.startsWith('https://') ||
          !z.string().url().safeParse(webhookUrl).success
        )
          throw createApiServiceError('Salesloft requires an HTTPS webhook URL.');
        const client = new Client({ token: ctx.auth.token });
        await requireTeam(client, value);
        const callbackToken = randomBytes(32).toString('hex');
        let raw: unknown;
        try {
          raw = payloadValue(
            await client.createWebhook(webhookUrl, callbackToken, value.eventType)
          );
        } catch (error) {
          const status = getUpstreamErrorStatus(error);
          if (status === undefined || status === 408 || status >= 500) {
            try {
              await rollbackCreate(client, value, webhookUrl, callbackToken);
            } catch {
              ctx.warn('salesloft_webhook_create_rollback_unverified');
            }
          }
          throw error;
        }
        const result = subscription.safeParse(raw);
        if (
          !result.success ||
          result.data.tenant_id !== value.teamId ||
          result.data.event_type !== value.eventType ||
          result.data.callback_url !== webhookUrl ||
          result.data.callback_token !== callbackToken
        ) {
          await rollbackCreate(client, value, webhookUrl, callbackToken, raw);
          throw createApiServiceError(
            'Salesloft returned an unexpected webhook configuration.'
          );
        }
        return {
          webhookRegistrationIdentifier: String(result.data.id),
          webhookRegistrationPayload: {
            ...value,
            subscriptionId: result.data.id,
            secret: callbackToken,
            oauthClientId: ctx.auth.oauthClientId
          }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid Salesloft webhook registration.'
        );
        const client = new Client({ token: ctx.auth.token });
        await requireTeam(client, saved);
        const app = ctx.auth.oauthClientId;
        if (
          saved.oauthClientId !== undefined &&
          app !== undefined &&
          app !== saved.oauthClientId
        )
          throw createApiServiceError(
            'The Salesloft credential belongs to a different OAuth application.'
          );
        // A 204 proves removal. A 404 only proves absence if this list covers the saved app.
        await removeSubscription(
          client,
          saved.subscriptionId,
          saved.teamId,
          app !== undefined && app === saved.oauthClientId
        );
      }
    },
    process: async ctx => {
      const { request } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `salesloft_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_not_allowed', 405, { Allow: 'POST' });
      const signature = request.headers.get('x-salesloft-signature');
      if (!signature || !/^[a-f0-9]{40}$/i.test(signature))
        return skip('signature_invalid', 401);
      const body = new Uint8Array(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: saved.data.secret,
          payload: body,
          algorithm: 'sha1',
          digest: 'hex',
          signature: signature.toLowerCase()
        })
      )
        return skip('signature_invalid', 401);
      // The subscription has its own secret, and the provider identifies its event via this header.
      const delivered = eventType.safeParse(request.headers.get('x-salesloft-event'));
      if (!delivered.success) return skip('type_unsupported', 200);
      if (delivered.data !== saved.data.eventType) return skip('event_mismatch', 403);
      let raw: unknown;
      try {
        raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
      } catch {
        return skip('body_invalid', 400);
      }
      const data = resource.safeParse(payloadValue(raw));
      if (!data.success) return skip('envelope_invalid', 400);
      // Salesloft provides no delivery ID or signed timestamp. Identical retries share an ID.
      const digest = createHash('sha256').update(body).digest('hex');
      const eventId = `${delivered.data}:${data.data.id}:${digest}`;
      return {
        events: [
          {
            payload: {
              eventType: delivered.data,
              eventId,
              teamId: saved.data.teamId,
              resource: data.data
            },
            idempotencyKey: eventId,
            matchers: []
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  // Automatic groups route by the webhook target subscription.
  .routingMatchers(async () => [])
  .build();

export const salesTriggers = types.map(type =>
  SlateTrigger.create(spec, { key: type, name: eventNames[type] })
    .triggerGroup(salesEvents)
    .input(eventSchema)
    .output(output)
    .eventAttributes(['teamId', 'resourceId', 'accountId', 'personId', 'cadenceId'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return event.success && event.data.eventType === type;
    })
    .map(async ({ input }) => ({
      id: input.eventId,
      type: input.eventType.replace('_', '.'),
      output: {
        eventId: input.eventId,
        teamId: input.teamId,
        resourceId: input.resource.id,
        accountId: input.resource.account?.id,
        personId: type.startsWith('person_') ? input.resource.id : input.resource.person?.id,
        cadenceId: input.resource.cadence?.id,
        resource: input.resource
      }
    }))
    .build()
);
