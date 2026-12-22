import {
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { PandaDocClient } from '../lib/client';
import { pandadocServiceError } from '../lib/errors';
import { spec } from '../spec';

const type = 'document_state_changed';
const workspaceId = z.string().min(1).max(128);
const target = z.object({ workspaceId });
const registration = target.extend({
  subscriptionId: z.uuid(),
  sharedKey: z.string().min(1).max(512)
});
const remoteIdentity = z.object({ uuid: z.uuid(), workspace_id: workspaceId });
const remoteHook = remoteIdentity.extend({
  active: z.literal(true),
  status: z.literal('ACTIVE'),
  url: z.string(),
  shared_key: registration.shape.sharedKey,
  triggers: z.array(z.string())
});
const remoteList = z.object({
  items: z.array(remoteIdentity.extend({ uuid: z.uuid().nullable() })).max(300)
});
const httpsUrl = z.url({ protocol: /^https$/ }).refine(value => {
  const url = new URL(value);
  return !url.username && !url.password && !url.hash && !url.searchParams.has('signature');
});
const envelope = z.array(z.object({ event: z.string(), data: z.unknown() })).min(1);
const document = z.object({
  id: z.string().min(1),
  name: z.string(),
  status: z.string().startsWith('document.'),
  date_modified: z.iso.datetime({ offset: true })
});
const eventSchema = z.object({
  event: z.literal(type),
  workspaceId,
  subscriptionId: z.uuid(),
  deliveryId: z.uuid(),
  index: z.number().int().nonnegative(),
  data: document
});
const output = z.object({
  workspaceId,
  documentId: z.string(),
  name: z.string(),
  status: z.string(),
  modifiedAt: z.string()
});
const eventId = (e: z.infer<typeof eventSchema>) =>
  `${e.workspaceId}:${e.subscriptionId}:${e.deliveryId}:${e.index}`;

async function workspace(client: PandaDocClient) {
  return parseWithServiceError(
    z.object({ workspace: workspaceId, workspace_name: z.string().min(1).optional() }),
    await client.getCurrentMember(),
    'PandaDoc did not identify the current workspace.'
  );
}

export const documentEvents = triggerGroup(spec, {
  key: 'document_events',
  name: 'Document Events',
  description: 'Document state changes in the connected PandaDoc workspace.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw pandadocServiceError('Invalid PandaDoc page token.');
        const client = new PandaDocClient(ctx.auth);
        const member = await workspace(client);
        const items = parseWithServiceError(
          remoteList,
          await client.listWebhookSubscriptions(),
          'Invalid PandaDoc subscription list.'
        ).items;
        if (items.some(item => item.workspace_id !== member.workspace)) {
          throw pandadocServiceError(
            'The active PandaDoc workspace does not match the webhook workspace.'
          );
        }
        return {
          targets: [
            {
              webhookTargetIdentifier: member.workspace,
              webhookTargetPayload: { workspaceId: member.workspace },
              metadata: { workspaceId: member.workspace },
              targetOwnership: 'multi_user',
              name: member.workspace_name ?? 'PandaDoc workspace'
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const expected = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid PandaDoc webhook target.'
        );
        const client = new PandaDocClient(ctx.auth);
        if (
          expected.workspaceId !== ctx.input.webhookTargetIdentifier ||
          (await workspace(client)).workspace !== expected.workspaceId
        ) {
          throw pandadocServiceError(
            'The current PandaDoc workspace does not match the webhook target.'
          );
        }
        const url = parseWithServiceError(
          httpsUrl,
          ctx.input.webhookUrl,
          'PandaDoc requires an HTTPS webhook URL without a signature parameter.'
        );
        const created = await client.createWebhookSubscription({
          name: 'Document state changes',
          url,
          active: true,
          triggers: [type]
        });
        const parsed = remoteHook.safeParse(created);
        if (
          !parsed.success ||
          parsed.data.workspace_id !== expected.workspaceId ||
          parsed.data.url !== url ||
          parsed.data.triggers.length !== 1 ||
          parsed.data.triggers[0] !== type
        ) {
          const createdId = z.uuid().safeParse(created?.uuid);
          if (createdId.success) {
            try {
              await client.deleteWebhookSubscription(createdId.data);
            } catch {
              ctx.warn({ message: 'pandadoc_webhook_registration_rollback_failed' });
            }
          } else {
            ctx.warn({ message: 'pandadoc_webhook_registration_id_unavailable' });
          }
          throw pandadocServiceError(
            'PandaDoc did not confirm the requested webhook configuration.'
          );
        }
        return {
          webhookRegistrationIdentifier: parsed.data.uuid,
          webhookRegistrationPayload: {
            workspaceId: expected.workspaceId,
            subscriptionId: parsed.data.uuid,
            sharedKey: parsed.data.shared_key
          }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved PandaDoc webhook.'
        );
        const client = new PandaDocClient(ctx.auth);
        if ((await workspace(client)).workspace !== saved.workspaceId) {
          throw pandadocServiceError(
            'The saved webhook belongs to a different PandaDoc workspace.'
          );
        }
        try {
          const hook = parseWithServiceError(
            remoteIdentity,
            await client.getWebhookSubscription(saved.subscriptionId),
            'Invalid PandaDoc subscription identity.'
          );
          if (hook.workspace_id !== saved.workspaceId || hook.uuid !== saved.subscriptionId) {
            throw pandadocServiceError(
              'The PandaDoc subscription does not match the saved webhook.'
            );
          }
          await client.deleteWebhookSubscription(saved.subscriptionId);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
          const items = parseWithServiceError(
            remoteList,
            await client.listWebhookSubscriptions(),
            'Invalid PandaDoc subscription list.'
          ).items;
          // An empty authorized workspace list proves absence. A nonempty list has
          // no documented continuation, so absence from that result is inconclusive.
          if (items.length !== 0) throw error;
        }
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `pandadoc_webhook_${reason}`;
        ctx.warn({ message: code });
        return skipWebhook(code, { status, headers });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const signatures = new URL(request.url).searchParams.getAll('signature');
      const signature = signatures[0];
      if (signatures.length !== 1 || !signature || !/^[a-f0-9]{64}$/.test(signature))
        return skip('signature_invalid', 403);
      const raw = Buffer.from(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: saved.data.sharedKey,
          signature,
          digest: 'hex',
          payload: raw
        })
      ) {
        return skip('signature_invalid', 403);
      }
      const delivery = z.uuid().safeParse(request.headers.get('x-pandadoc-webhook-event-id'));
      if (!delivery.success) return skip('delivery_id_invalid', 400);
      let payload: unknown;
      try {
        payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('json_invalid', 400);
      }
      const batch = envelope.safeParse(payload);
      if (!batch.success) return skip('envelope_invalid', 400);
      const events: {
        payload: z.infer<typeof eventSchema>;
        matchers: [];
        idempotencyKey: string;
      }[] = [];
      for (const [index, item] of batch.data.entries()) {
        if (item.event !== type) continue;
        const event = eventSchema.safeParse({
          ...item,
          workspaceId: saved.data.workspaceId,
          subscriptionId: saved.data.subscriptionId,
          deliveryId: delivery.data.toLowerCase(),
          index
        });
        if (!event.success) return skip('envelope_invalid', 400);
        // The per-subscription signing key authenticates this workspace; the
        // document payload has no documented independent workspace or hook ID.
        events.push({
          payload: event.data,
          matchers: [],
          idempotencyKey: eventId(event.data)
        });
      }
      if (!events.length) return skip('event_unsupported', 200);
      return { events, response: { status: 200 } };
    }
  })
  .routingMatchers(async () => [])
  .build();

export const documentStateChanged = SlateTrigger.create(spec, {
  key: type,
  name: 'Document State Changed'
})
  .triggerGroup(documentEvents)
  .input(eventSchema)
  .output(output)
  .eventAttributes(['workspaceId', 'documentId', 'status'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'document.state_changed',
    id: eventId(input),
    output: {
      workspaceId: input.workspaceId,
      documentId: input.data.id,
      name: input.data.name,
      status: input.data.status,
      modifiedAt: input.data.date_modified
    }
  }))
  .build();
