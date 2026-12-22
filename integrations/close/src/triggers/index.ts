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
import { Client, type CloseAuth } from '../lib/client';
import { spec } from '../spec';

const hookId = z.string().regex(/^whsub_[A-Za-z0-9]+$/);
const target = z.object({ organizationId: z.string().min(1) });
const signatureKey = z.string().regex(/^[a-f0-9]{64}$/i);
const registration = target.extend({ hookId, signatureKey, creatorId: z.string().min(1) });
const families = [
  { object: 'lead', key: 'lead_changed', name: 'Lead Changed' },
  { object: 'contact', key: 'contact_changed', name: 'Contact Changed' },
  { object: 'opportunity', key: 'opportunity_changed', name: 'Opportunity Changed' }
] as const;
const actions = ['created', 'updated', 'deleted'] as const;
// Close merges later updates into the same event ID with a newer date_updated.
const occurrenceId = (event: { id: string; date_updated: string }) =>
  `${event.id}:${event.date_updated}`;
const requested = families.flatMap(({ object }) =>
  actions.map(action => ({ object_type: object, action }))
);
const eventSchema = z
  .object({
    id: z.string().min(1),
    organization_id: z.string().min(1),
    object_id: z.string().min(1),
    object_type: z.string().min(1),
    action: z.string().min(1),
    date_updated: z.string().min(1),
    lead_id: z.string().nullish()
  })
  .passthrough();
const delivery = z.object({ subscription_id: hookId, event: eventSchema });
const subscription = z.object({
  id: hookId,
  signature_key: signatureKey,
  url: z.string(),
  status: z.literal('active'),
  verify_ssl: z.literal(true),
  created_by: z.string().min(1),
  events: z.array(
    z.object({
      object_type: z.string(),
      action: z.string(),
      extra_filter: z.record(z.string(), z.unknown()).nullish()
    })
  )
});
const listSchema = z.object({
  data: z.array(z.object({ id: hookId })),
  has_more: z.boolean().optional()
});
const adminRole = z.object({
  id: z.string(),
  name: z.literal('Admin'),
  editable: z.literal(false)
});

const current = async (client: Client, auth: CloseAuth) => {
  const me = await client.getMe();
  const organizationId =
    me.organization_id ??
    auth.organizationId ??
    (me.organizations.length === 1 ? me.organizations[0]?.id : undefined);
  const org = me.organizations.find(item => item.id === organizationId);
  if (!org || (auth.organizationId && auth.organizationId !== org.id))
    throw createApiServiceError(
      'Close could not identify the credential’s organization. Reconnect with organization-specific OAuth.'
    );
  const membership = me.memberships.find(
    item => item.organization_id === org.id && item.user_id === me.id
  );
  return { org, userId: me.id, roleId: membership?.role_id };
};
const httpsUrl = (value: string) => {
  const url = z.url({ protocol: /^https$/ }).safeParse(value);
  if (!url.success || new URL(value).username || new URL(value).password)
    throw createApiServiceError(
      'Close webhooks require an HTTPS URL without embedded credentials.'
    );
};

export const crmEvents = triggerGroup(spec, {
  key: 'crm_events',
  name: 'CRM Events',
  description: 'Watch changes to Close leads, contacts and opportunities.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw createApiServiceError('Invalid Close target page token.');
        const client = new Client(ctx.auth);
        try {
          const { org } = await current(client, ctx.auth);
          await client.listWebhooks();
          return {
            targets: [
              {
                webhookTargetIdentifier: org.id,
                webhookTargetPayload: { organizationId: org.id },
                targetOwnership: 'single_user',
                name: org.name,
                metadata: { organizationId: org.id }
              }
            ],
            nextPageToken: null
          };
        } catch (error) {
          const status = getUpstreamErrorStatus(error);
          if (status === 403 || status === 404) return { targets: [], nextPageToken: null };
          throw error;
        }
      },
      webhookRegister: async ctx => {
        const { organizationId } = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Close webhook target.'
        );
        httpsUrl(ctx.input.webhookUrl);
        const client = new Client(ctx.auth);
        const { org, userId } = await current(client, ctx.auth);
        if (org.id !== organizationId || organizationId !== ctx.input.webhookTargetIdentifier)
          throw createApiServiceError(
            'The Close webhook target no longer matches the connected organization.'
          );
        const response = await client.createWebhook({
          url: ctx.input.webhookUrl,
          events: requested
        });
        const recoverable = z.object({ id: hookId }).safeParse(response);
        const created = subscription.safeParse(response);
        if (
          !created.success ||
          created.data.url !== ctx.input.webhookUrl ||
          created.data.created_by !== userId ||
          created.data.events.length !== requested.length ||
          requested.some(
            expected =>
              !created.data.events.some(
                actual =>
                  actual.action === expected.action &&
                  actual.object_type === expected.object_type &&
                  Object.keys(actual.extra_filter ?? {}).length === 0
              )
          )
        ) {
          if (recoverable.success) await client.deleteWebhook(recoverable.data.id);
          throw createApiServiceError(
            'Close did not confirm the requested webhook configuration.'
          );
        }
        return {
          webhookRegistrationIdentifier: created.data.id,
          webhookRegistrationPayload: {
            organizationId,
            hookId: created.data.id,
            signatureKey: created.data.signature_key,
            creatorId: userId
          }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Close webhook.'
        );
        const client = new Client(ctx.auth);
        const { org, userId, roleId } = await current(client, ctx.auth);
        if (org.id !== saved.organizationId)
          throw createApiServiceError(
            'The Close webhook belongs to a different organization.'
          );
        try {
          await client.deleteWebhook(saved.hookId);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
          if (userId !== saved.creatorId) {
            if (!roleId) throw error;
            // Close grants organization-wide webhook access to the built-in Admin role.
            const role = adminRole.safeParse(await client.getRole(roleId));
            if (!role.success || role.data.id !== roleId) throw error;
          }
          const listing = listSchema.safeParse(await client.listWebhooks());
          if (
            !listing.success ||
            listing.data.has_more ||
            listing.data.data.some(item => item.id === saved.hookId)
          )
            throw error;
        }
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (reason: string, status: number) => {
        const code = `close_webhook_${reason}`;
        ctx.warn({ reason: code });
        return skipWebhook(code, {
          status,
          body: '',
          headers: status === 405 ? { Allow: 'POST' } : undefined
        });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST') return reject('method_invalid', 405);
      const signature = request.headers.get('close-sig-hash');
      const time = request.headers.get('close-sig-timestamp');
      if (!signature || !/^[a-f0-9]{64}$/.test(signature) || !time || !/^\d{1,12}$/.test(time))
        return reject('signature_headers_invalid', 401);
      // The signed timestamp is the delivery time. Allow five minutes of clock skew.
      if (Math.abs(Date.now() / 1000 - Number(time)) > 300)
        return reject('signature_stale', 401);
      let raw: ArrayBuffer;
      try {
        raw = await request.arrayBuffer();
      } catch {
        return reject('body_invalid', 400);
      }
      if (
        !verifyHmacSignature({
          secret: Buffer.from(saved.data.signatureKey, 'hex'),
          payload: Buffer.concat([Buffer.from(time), Buffer.from(raw)]),
          digest: 'hex',
          signature
        })
      )
        return reject('signature_invalid', 401);
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return reject('body_invalid', 400);
      }
      const parsed = delivery.safeParse(body);
      if (!parsed.success) return reject('envelope_invalid', 400);
      const { event, subscription_id } = parsed.data;
      if (
        subscription_id !== saved.data.hookId ||
        event.organization_id !== saved.data.organizationId
      )
        return reject('identity_mismatch', 403);
      if (
        !requested.some(
          item => item.object_type === event.object_type && item.action === event.action
        )
      )
        return reject('event_unsupported', 200);
      return {
        events: [{ payload: event, matchers: [], idempotencyKey: occurrenceId(event) }],
        response: { status: 200, body: '' }
      };
    }
  })
  // Automatic webhooks route by the target subscription.
  .routingMatchers(async () => [])
  .build();

const outputSchema = z.object({
  eventId: z.string(),
  organizationId: z.string(),
  objectId: z.string(),
  leadId: z.string().nullable(),
  action: z.string(),
  updatedAt: z.string(),
  event: eventSchema
});
export const crmTriggers = families.map(({ object, key, name }) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(crmEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['organizationId', 'objectId', 'leadId', 'action'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return (
        event.success &&
        event.data.object_type === object &&
        actions.some(action => action === event.data.action)
      );
    })
    .map(async ({ input }) => ({
      type: `${object}.${input.action}`,
      id: occurrenceId(input),
      output: {
        eventId: input.id,
        organizationId: input.organization_id,
        objectId: input.object_id,
        leadId: input.lead_id ?? null,
        action: input.action,
        updatedAt: input.date_updated,
        event: input
      }
    }))
    .build()
);
