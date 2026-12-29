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

const kinds = {
  NEW_WORK_ORDER: {
    key: 'work_order_created',
    name: 'Work Order Created',
    type: 'work_order.created'
  },
  WORK_ORDER_CHANGE: {
    key: 'work_order_updated',
    name: 'Work Order Updated',
    type: 'work_order.updated'
  },
  WORK_ORDER_STATUS_CHANGE: {
    key: 'work_order_status_changed',
    name: 'Work Order Status Changed',
    type: 'work_order.status_changed'
  },
  WORK_ORDER_DELETE: {
    key: 'work_order_deleted',
    name: 'Work Order Deleted',
    type: 'work_order.deleted'
  }
} as const;
const eventType = z.enum(Object.keys(kinds) as (keyof typeof kinds)[]);
const id = z.number().int().positive();
const target = z.object({ orgId: id, eventType });
const urlSchema = z
  .string()
  .url()
  .max(512)
  .refine(value => value.startsWith('https://'));
const secretSchema = z.string().min(1).max(2048);
const registration = target.extend({ hookId: id, url: urlSchema, secret: secretSchema });
const cursor = z.string().min(1).max(4096);
const discoveryToken = z.object({ cursor, page: z.number().int().min(1).max(9) });
const organizations = z.object({
  organizations: z.array(z.object({ id, name: z.string() })).max(200),
  nextCursor: cursor.nullable()
});
const hook = z.object({
  subscription: z.object({ id, type: eventType, url: urlSchema, status: z.literal('VALID') })
});
const workOrderSnapshot = z.object({
  title: z.string().nullish(),
  assetId: id.nullish(),
  locationId: id.nullish(),
  assigneeIds: z.array(id).optional(),
  priority: z.string().nullish()
});
const event = target.extend({
  workOrderId: id,
  occurredAt: z.string().datetime({ offset: true }),
  workOrderExternalId: z.string().nullish(),
  customerId: id.nullish(),
  userId: id.optional(),
  oldStatus: z.string().optional(),
  newStatus: z.string().optional(),
  oldSubStatus: z.string().nullish(),
  newSubStatus: z.string().nullish(),
  newWorkOrder: workOrderSnapshot.optional(),
  WorkOrder: workOrderSnapshot.optional()
});
const output = event.omit({ eventType: true });
const key = (item: z.infer<typeof target>) => `maintainx:${item.orgId}:${item.eventType}`;
const eventId = (row: z.infer<typeof event>) =>
  `${row.orgId}:${row.eventType}:${row.workOrderId}:${row.occurredAt}:${row.newStatus ?? ''}:${row.newSubStatus ?? ''}`;
const skip = (reason: string, status: number, headers?: Record<string, string>) =>
  skipWebhook(`maintainx_webhook_${reason}`, { status, headers });

async function organizationPage(client: Client, value?: string) {
  return parseWithServiceError(
    organizations,
    await client.listOrganizations({ limit: 200, cursor: value }),
    'MaintainX returned an invalid organization list.'
  );
}

async function organizationClient(
  auth: { token: string; requiresOrganizationId?: boolean },
  orgId: number
) {
  const client = new Client({ token: auth.token });
  let current: string | undefined;
  const seen = new Set<string>();
  for (let page = 0; page < 10; page++) {
    const result = await organizationPage(client, current);
    if (result.organizations.some(org => org.id === orgId)) {
      const single =
        page === 0 && result.organizations.length === 1 && result.nextCursor === null;
      return new Client({
        token: auth.token,
        organizationId: single && !auth.requiresOrganizationId ? undefined : String(orgId)
      });
    }
    if (!result.nextCursor || seen.has(result.nextCursor)) break;
    seen.add(result.nextCursor);
    current = result.nextCursor;
  }
  throw createApiServiceError(
    'The MaintainX key could not verify access to this organization.'
  );
}

function signature(value: string | null) {
  if (!value) return null;
  const parts = value.split(',').map(part => part.trim());
  const stamps = parts.filter(part => part.startsWith('t='));
  const hashes = parts.filter(part => part.startsWith('v1='));
  if (
    stamps.length !== 1 ||
    hashes.length !== 1 ||
    !/^t=\d{1,13}$/.test(stamps[0]!) ||
    !/^v1=[a-f0-9]{64}$/.test(hashes[0]!)
  )
    return null;
  return { time: stamps[0]!.slice(2), hash: hashes[0]!.slice(3) };
}

export let workOrderEvents = triggerGroup(spec, {
  key: 'work_orders',
  name: 'Work Order Events',
  eventSchema: event
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        const client = new Client({ token: ctx.auth.token });
        const token =
          ctx.input.pageToken == null
            ? null
            : parseWithServiceError(
                discoveryToken,
                ctx.input.pageToken,
                'Invalid MaintainX discovery token.'
              );
        const result = await organizationPage(client, token?.cursor);
        const page = token?.page ?? 0;
        if (result.nextCursor !== null && result.nextCursor === token?.cursor) {
          throw createApiServiceError('MaintainX repeated the organization discovery cursor.');
        }
        const isPartial = result.nextCursor !== null && page === 9;
        if (isPartial) ctx.warn('maintainx_webhook_discovery_limit');
        return {
          targets: [
            ...new Map(result.organizations.map(org => [org.id, org])).values()
          ].flatMap(org =>
            eventType.options.map(type => ({
              webhookTargetIdentifier: key({ orgId: org.id, eventType: type }),
              webhookTargetPayload: { orgId: org.id, eventType: type },
              metadata: { organizationId: org.id, eventType: type },
              name: `${org.name} — ${kinds[type].name}`,
              targetOwnership: 'multi_user' as const
            }))
          ),
          isPartial,
          nextPageToken:
            result.nextCursor && !isPartial
              ? { cursor: result.nextCursor, page: page + 1 }
              : null
        };
      },
      webhookRegister: async ctx => {
        const selected = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid MaintainX subscription target.'
        );
        if (key(selected) !== ctx.input.webhookTargetIdentifier)
          throw createApiServiceError('The MaintainX target has changed.');
        const url = parseWithServiceError(
          urlSchema,
          ctx.input.webhookUrl,
          'MaintainX requires an HTTPS callback URL of at most 512 characters.'
        );
        const client = await organizationClient(ctx.auth, selected.orgId);
        const result = await client.createSubscription({
          type: selected.eventType,
          url,
          // Without this option deliveries carry no `newWorkOrder` / `WorkOrder` data.
          options: { serializeEntity: true }
        });
        const hookId = parseWithServiceError(
          id,
          result?.id,
          'MaintainX did not return a subscription ID.'
        );
        try {
          const current = hook.safeParse(await client.getSubscription(hookId));
          if (
            result.status !== 'VALID' ||
            !current.success ||
            current.data.subscription.id !== hookId ||
            current.data.subscription.type !== selected.eventType ||
            current.data.subscription.url !== url
          ) {
            throw createApiServiceError(
              'MaintainX did not activate the requested subscription. Pending approval requires MaintainX support.'
            );
          }
          const secret = parseWithServiceError(
            secretSchema,
            result.secret ?? (await client.getSubscriptionSecret(hookId))?.secret,
            'MaintainX did not provide a webhook signing secret.'
          );
          return {
            webhookRegistrationIdentifier: String(hookId),
            webhookRegistrationPayload: { ...selected, hookId, url, secret }
          };
        } catch (error) {
          await client.deleteSubscription(hookId);
          throw error;
        }
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid MaintainX registration.'
        );
        const client = await organizationClient(ctx.auth, saved.orgId);
        const existing = parseWithServiceError(
          z.object({ subscription: z.object({ id, type: eventType, url: urlSchema }) }),
          await client.getSubscription(saved.hookId),
          'MaintainX returned an invalid subscription.'
        );
        if (
          existing.subscription.id !== saved.hookId ||
          existing.subscription.type !== saved.eventType ||
          existing.subscription.url !== saved.url
        )
          throw createApiServiceError('The MaintainX subscription identity has changed.');
        // The API has no authorized subscription list to disambiguate a 404.
        await client.deleteSubscription(saved.hookId);
      }
    },
    process: async ctx => {
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      const request = ctx.input.request;
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const bodySignature = signature(
        request.headers.get('x-maintainx-webhook-body-signature')
      );
      const uriSignature = signature(request.headers.get('x-maintainx-webhook-uri-signature'));
      if (!bodySignature || !uriSignature) return skip('signature_header_invalid', 401);
      if (
        [bodySignature, uriSignature].some(
          value =>
            // The signature guide does not state the timestamp unit; accept either.
            Math.abs(Date.now() - Number(value.time) * (value.time.length > 11 ? 1 : 1000)) >
            300_000
        )
      ) {
        return skip('signature_stale', 401);
      }
      const raw = new Uint8Array(await request.arrayBuffer());
      const secret = saved.data.secret;
      if (
        !verifyHmacSignature({
          secret,
          payload: Buffer.concat([Buffer.from(`${bodySignature.time}.`), raw]),
          digest: 'hex',
          signature: bodySignature.hash
        }) ||
        !verifyHmacSignature({
          secret,
          payload: `${uriSignature.time}.${saved.data.url}`,
          digest: 'hex',
          signature: uriSignature.hash
        })
      )
        return skip('signature_invalid', 401);
      let payload: unknown;
      try {
        payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('json_invalid', 400);
      }
      const identity = z.object({ orgId: id, eventType: z.string() }).safeParse(payload);
      if (!identity.success) return skip('payload_invalid', 400);
      if (identity.data.orgId !== saved.data.orgId) return skip('organization_mismatch', 403);
      if (!eventType.safeParse(identity.data.eventType).success)
        return skip('unsupported_event', 200);
      if (identity.data.eventType !== saved.data.eventType)
        return skip('subscription_mismatch', 403);
      const parsed = event.safeParse(payload);
      if (
        !parsed.success ||
        (parsed.data.eventType === 'WORK_ORDER_STATUS_CHANGE' &&
          (!parsed.data.oldStatus || !parsed.data.newStatus))
      )
        return skip('payload_invalid', 400);
      return {
        events: [{ payload: parsed.data, matchers: [], idempotencyKey: eventId(parsed.data) }],
        response: { status: 200 }
      };
    }
  })
  // Automatic registration routes by the organization and event subscription.
  .routingMatchers(async () => [])
  .build();

export let workOrderTriggers = eventType.options.map(type =>
  SlateTrigger.create(spec, kinds[type])
    .triggerGroup(workOrderEvents)
    .input(event)
    .output(output)
    .eventAttributes(['orgId', 'workOrderId', 'newStatus'])
    .matches(payload => {
      const parsed = event.safeParse(payload);
      return (
        parsed.success &&
        parsed.data.eventType === type &&
        (type !== 'WORK_ORDER_STATUS_CHANGE' ||
          Boolean(parsed.data.oldStatus && parsed.data.newStatus))
      );
    })
    .map(async ({ input }) => ({
      type: kinds[type].type,
      id: eventId(input),
      output: output.parse(input)
    }))
    .build()
);
