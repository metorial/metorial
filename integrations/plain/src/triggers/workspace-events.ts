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

const version = '2026-10-26';
const types = [
  'thread.thread_created',
  'thread.thread_status_transitioned',
  'customer.customer_created'
] as const;
const id = z.string().min(1);
const workspace = z.object({ id, name: z.string().min(1) });
const registration = z.object({ workspaceId: id, webhookId: id, signingSecret: id });
const timestamp = z.iso.datetime({ offset: true });
const envelope = z.object({
  id,
  type: id,
  workspaceId: id,
  timestamp,
  webhookMetadata: z.object({
    webhookTargetId: id,
    webhookTargetVersion: id,
    webhookDeliveryAttemptTimestamp: timestamp
  }),
  payload: z.record(z.string(), z.unknown())
});
const customer = z.looseObject({ id });
const thread = z.looseObject({
  id,
  customer,
  title: z.string().nullable().optional(),
  status: id
});
const created = envelope.extend({
  type: z.literal(types[0]),
  payload: z.looseObject({ eventType: z.literal(types[0]), thread })
});
const statusChanged = envelope.extend({
  type: z.literal(types[1]),
  payload: z.looseObject({ eventType: z.literal(types[1]), thread, previousThread: thread })
});
const customerCreated = envelope.extend({
  type: z.literal(types[2]),
  payload: z.looseObject({ eventType: z.literal(types[2]), customer })
});
const eventSchema = z.discriminatedUnion('type', [created, statusChanged, customerCreated]);

const hookResponse = z.object({
  id,
  url: z.string(),
  version: z.string(),
  isEnabled: z.boolean(),
  eventSubscriptions: z.array(z.object({ eventType: z.string() }))
});
const hookList = z.object({
  edges: z.array(z.object({ node: z.object({ id }) })),
  pageInfo: z.object({ hasNextPage: z.literal(false) })
});

const getWorkspace = async (client: Client) =>
  parseWithServiceError(
    workspace,
    await client.getWebhookWorkspace(),
    'Plain workspace is unavailable.'
  );

const requireSecret = (secret: string | undefined) => {
  if (!secret) {
    throw createApiServiceError(
      'Reconnect with the workspace HMAC secret from Plain Settings > Request signing to receive events.'
    );
  }
  return secret;
};

const removeHook = async (client: Client, hookId: string) => {
  try {
    await client.deleteWebhookTarget(hookId);
  } catch (error) {
    // Not-found and permission failures can look alike: trust only an authorized complete list.
    const list = hookList.safeParse(await client.listWebhookTargetIds().catch(() => null));
    if (!list.success || list.data.edges.some(({ node }) => node.id === hookId)) throw error;
  }
};

export const workspaceEvents = triggerGroup(spec, {
  key: 'workspace_events',
  name: 'Workspace Events',
  description: 'Watch new customers, new threads, and thread status changes.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken != null) {
          throw createApiServiceError(
            'Plain workspace discovery does not accept a page token.'
          );
        }
        requireSecret(ctx.auth.webhookSigningSecret);
        const { id: workspaceId, name } = await getWorkspace(new Client(ctx.auth));
        return {
          targets: [
            {
              webhookTargetIdentifier: workspaceId,
              name,
              metadata: { workspaceId },
              webhookTargetPayload: { workspaceId },
              targetOwnership: 'multi_user'
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const { webhookUrl, webhookTargetIdentifier, webhookTargetPayload } = ctx.input;
        const { workspaceId } = parseWithServiceError(
          registration.pick({ workspaceId: true }),
          webhookTargetPayload,
          'Invalid Plain webhook target.'
        );
        const signingSecret = requireSecret(ctx.auth.webhookSigningSecret);
        const client = new Client(ctx.auth);
        const url = z.url({ protocol: /^https$/ }).safeParse(webhookUrl);
        if (!url.success || new URL(url.data).username || new URL(url.data).password) {
          throw createApiServiceError('A public HTTPS URL without credentials is required.');
        }
        if (
          webhookTargetIdentifier !== workspaceId ||
          (await getWorkspace(client)).id !== workspaceId
        ) {
          throw createApiServiceError('Plain API key belongs to a different workspace.');
        }
        const response = await client.createWebhookTarget({
          url: webhookUrl,
          description: 'Workspace event notifications',
          version,
          isEnabled: true,
          eventSubscriptions: types.map(eventType => ({ eventType }))
        });
        const parsed = hookResponse.safeParse(response);
        if (
          !parsed.success ||
          parsed.data.url !== webhookUrl ||
          parsed.data.version !== version ||
          !parsed.data.isEnabled ||
          parsed.data.eventSubscriptions.length !== types.length ||
          !types.every(type =>
            parsed.data.eventSubscriptions.some(({ eventType }) => type === eventType)
          )
        ) {
          const createdId = z.object({ id }).safeParse(response);
          if (createdId.success) await removeHook(client, createdId.data.id);
          throw createApiServiceError(
            'Plain did not confirm the requested webhook configuration.'
          );
        }
        return {
          webhookRegistrationIdentifier: parsed.data.id,
          webhookRegistrationPayload: { workspaceId, webhookId: parsed.data.id, signingSecret }
        };
      },
      webhookUnregister: async ctx => {
        const { workspaceId, webhookId } = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Plain webhook.'
        );
        const client = new Client(ctx.auth);
        if ((await getWorkspace(client)).id !== workspaceId) {
          throw createApiServiceError('Plain API key belongs to a different workspace.');
        }
        await removeHook(client, webhookId);
      }
    },
    process: async ctx => {
      const { request } = ctx.input;
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `plain_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers });
      };
      if (!saved.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST') return reject('method_invalid', 405, { Allow: 'POST' });
      const signature = request.headers.get('Plain-Request-Signature');
      if (!signature || !/^[a-f0-9]{64}$/.test(signature))
        return reject('signature_invalid', 403);
      let bytes: Uint8Array;
      try {
        bytes = new Uint8Array(await request.arrayBuffer());
      } catch {
        return reject('body_invalid', 400);
      }
      if (
        !verifyHmacSignature({
          secret: saved.data.signingSecret,
          payload: bytes,
          digest: 'hex',
          signature
        })
      ) {
        return reject('signature_invalid', 403);
      }
      let raw: unknown;
      try {
        raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      } catch {
        return reject('body_invalid', 400);
      }
      const parsed = envelope.safeParse(raw);
      if (!parsed.success) return reject('envelope_invalid', 400);
      const event = parsed.data;
      const metadata = event.webhookMetadata;
      if (
        event.workspaceId !== saved.data.workspaceId ||
        metadata.webhookTargetId !== saved.data.webhookId ||
        metadata.webhookTargetVersion !== version ||
        request.headers.get('Plain-Workspace-Id') !== event.workspaceId ||
        request.headers.get('Plain-Webhook-Target-Id') !== metadata.webhookTargetId ||
        request.headers.get('Plain-Webhook-Target-Version') !== metadata.webhookTargetVersion
      ) {
        return reject('identity_mismatch', 403);
      }
      // Check signed attempt time, not the event time: Plain can retry for about five days.
      if (
        Math.abs(Date.now() - Date.parse(metadata.webhookDeliveryAttemptTimestamp)) >
        10 * 60_000
      ) {
        return reject('attempt_stale', 403);
      }
      if (!types.some(type => type === event.type)) return reject('event_unsupported', 200);
      const supported = eventSchema.safeParse(event);
      if (!supported.success) return reject('payload_invalid', 400);
      return {
        events: [{ payload: supported.data, matchers: [], idempotencyKey: event.id }],
        response: { status: 200 }
      };
    }
  })
  // Automatic subscriptions route by the saved workspace target.
  .routingMatchers(async () => [])
  .build();

const threadOutput = z.object({
  workspaceId: id,
  threadId: id,
  customerId: id,
  title: z.string().nullable().optional(),
  status: id,
  occurredAt: timestamp
});
const threadFields = (event: z.infer<typeof created> | z.infer<typeof statusChanged>) => ({
  workspaceId: event.workspaceId,
  threadId: event.payload.thread.id,
  customerId: event.payload.thread.customer.id,
  title: event.payload.thread.title,
  status: event.payload.thread.status,
  occurredAt: event.timestamp
});

export const threadCreated = SlateTrigger.create(spec, {
  key: 'thread_created',
  name: 'Thread Created'
})
  .triggerGroup(workspaceEvents)
  .input(created)
  .output(threadOutput)
  .eventAttributes(['workspaceId', 'threadId', 'customerId', 'status'])
  .matches(value => created.safeParse(value).success)
  .map(async ({ input }) => ({ type: input.type, id: input.id, output: threadFields(input) }))
  .build();

export const threadStatusChanged = SlateTrigger.create(spec, {
  key: 'thread_status_changed',
  name: 'Thread Status Changed'
})
  .triggerGroup(workspaceEvents)
  .input(statusChanged)
  .output(threadOutput.extend({ previousStatus: id }))
  .eventAttributes(['workspaceId', 'threadId', 'customerId', 'status'])
  .matches(value => statusChanged.safeParse(value).success)
  .map(async ({ input }) => ({
    type: input.type,
    id: input.id,
    output: { ...threadFields(input), previousStatus: input.payload.previousThread.status }
  }))
  .build();

export const newCustomer = SlateTrigger.create(spec, {
  key: 'customer_created',
  name: 'Customer Created'
})
  .triggerGroup(workspaceEvents)
  .input(customerCreated)
  .output(z.object({ workspaceId: id, customerId: id, occurredAt: timestamp, customer }))
  .eventAttributes(['workspaceId', 'customerId'])
  .matches(value => customerCreated.safeParse(value).success)
  .map(async ({ input }) => ({
    type: input.type,
    id: input.id,
    output: {
      workspaceId: input.workspaceId,
      customerId: input.payload.customer.id,
      occurredAt: input.timestamp,
      customer: input.payload.customer
    }
  }))
  .build();
