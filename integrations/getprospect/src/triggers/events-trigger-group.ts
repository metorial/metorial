import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';
import {
  apiVersion,
  envelope,
  eventTypes,
  objectId,
  registrationSchema,
  schemas
} from './event-schemas';

const target = registrationSchema.pick({ workspaceId: true });
const getWorkspace = async (api: Client) => {
  const { workspace } = await api.getCurrentUser();
  return parseWithServiceError(
    target.shape.workspaceId,
    workspace?.id,
    'GetProspect did not return a workspace for this API key.'
  );
};
const created = z.object({
  id: objectId,
  url: registrationSchema.shape.url,
  events: z.array(z.string()),
  status: z.literal('active'),
  api_version: z.literal(apiVersion),
  type: z.literal('https'),
  secret: registrationSchema.shape.secret
});
const hookIdentity = created.pick({ id: true, url: true });
const hookPage = z.object({
  data: z.array(z.object({ id: objectId })).max(100),
  metadata: z.object({
    pagination: z.object({
      page: z.number().int().positive(),
      total_pages: z.number().int().nonnegative(),
      total_count: z.number().int().nonnegative()
    })
  })
});
const ack = { status: 200, body: '' };
const invalidWebhook = 'GetProspect returned an invalid webhook configuration.';

async function confirmMissing(api: Client, id: string) {
  const seen = new Set<string>();
  let totalCount: number | undefined;
  let totalPages: number | undefined;
  for (let page = 1; page <= 10; page++) {
    const result = parseWithServiceError(
      hookPage,
      await api.listV2Webhooks(page),
      'GetProspect returned an invalid webhook list.'
    );
    const pagination = result.metadata.pagination;
    if (
      pagination.page !== page ||
      pagination.total_pages > 10 ||
      (totalCount !== undefined &&
        (totalCount !== pagination.total_count || totalPages !== pagination.total_pages))
    ) {
      return false;
    }
    totalCount = pagination.total_count;
    totalPages = pagination.total_pages;
    for (const hook of result.data) {
      if (hook.id === id || seen.has(hook.id)) return false;
      seen.add(hook.id);
    }
    if (page >= totalPages) return seen.size === totalCount;
  }
  return false;
}

export const workspaceEvents = triggerGroup(spec, {
  key: 'workspace_events',
  name: 'Workspace Events',
  description:
    'Watch people and company saves, found emails, and finished bulk jobs in GetProspect.',
  eventSchema: envelope
})
  // Automatic webhook deliveries are scoped by the registration subscription.
  .routingMatchers(async () => [])
  .webhook({
    autoRegistration: {
      async webhookTargetList({ auth, input }) {
        if (input.pageToken != null) {
          throw createApiServiceError('Invalid GetProspect workspace page token.');
        }
        let workspaceId: number;
        try {
          workspaceId = await getWorkspace(new Client(auth));
        } catch (error) {
          if ([403, 404].some(status => getUpstreamErrorStatus(error) === status)) {
            return { targets: [], nextPageToken: null, isPartial: true };
          }
          throw error;
        }
        return {
          targets: [
            {
              webhookTargetIdentifier: String(workspaceId),
              name: `GetProspect workspace ${workspaceId}`,
              metadata: { workspaceId },
              // A webhook is disabled when its creating credential is removed.
              targetOwnership: 'single_user',
              webhookTargetPayload: { workspaceId }
            }
          ],
          nextPageToken: null
        };
      },
      async webhookRegister({ auth, input }) {
        const { workspaceId } = parseWithServiceError(
          target,
          input.webhookTargetPayload,
          'Invalid GetProspect workspace target.'
        );
        const url = z
          .url({ protocol: /^https$/ })
          .max(2048)
          .safeParse(input.webhookUrl);
        if (!url.success || new URL(url.data).username || new URL(url.data).password) {
          throw createApiServiceError(
            'GetProspect needs a public HTTPS webhook URL without credentials.'
          );
        }
        const api = new Client(auth);
        if (
          input.webhookTargetIdentifier !== String(workspaceId) ||
          (await getWorkspace(api)) !== workspaceId
        ) {
          throw createApiServiceError(
            'The GetProspect API key no longer belongs to this workspace.'
          );
        }
        const hook = await api.createV2Webhook(url.data, [...eventTypes], apiVersion);
        const config = created.safeParse(hook.data).data;
        if (
          !config ||
          ![200, 201].includes(hook.status) ||
          config.url !== url.data ||
          config.events.length !== eventTypes.length ||
          !eventTypes.every(event => config.events.includes(event))
        ) {
          const id = created.pick({ id: true }).safeParse(hook.data);
          // A 200 response is a previously registered hook. Only roll back a new hook we own.
          if (hook.status === 201 && id.success) await api.deleteV2Webhook(id.data.id);
          throw createApiServiceError(invalidWebhook);
        }
        return {
          webhookRegistrationIdentifier: config.id,
          webhookRegistrationPayload: {
            workspaceId,
            webhookId: config.id,
            url: url.data,
            secret: config.secret
          }
        };
      },
      async webhookUnregister({ auth, input }) {
        const { webhookId, workspaceId, url } = parseWithServiceError(
          registrationSchema,
          input.webhookRegistrationPayload,
          'Invalid GetProspect webhook registration.'
        );
        const api = new Client(auth);
        if ((await getWorkspace(api)) !== workspaceId) {
          throw createApiServiceError(
            'The GetProspect API key belongs to a different workspace.'
          );
        }
        try {
          const hook = parseWithServiceError(
            hookIdentity,
            await api.getV2Webhook(webhookId),
            invalidWebhook
          );
          if (hook.id !== webhookId || hook.url !== url) {
            throw createApiServiceError(
              'The GetProspect webhook no longer points to its registered URL.'
            );
          }
          await api.deleteV2Webhook(webhookId);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404 || !(await confirmMissing(api, webhookId)))
            throw error;
        }
      }
    },
    async process(ctx) {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, body: string) => {
        const code = `getprospect_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, {
          status,
          body,
          ...(status === 405 && { headers: { Allow: 'POST' } })
        });
      };
      const registration = registrationSchema.safeParse(webhookRegistrationPayload);
      if (!registration.success)
        return skip('registration_invalid', 500, 'Invalid webhook registration.');
      if (request.method !== 'POST') return skip('method_invalid', 405, 'Use POST.');

      const match = /^t=(\d{1,12}),v1=([a-f0-9]{64})$/u.exec(
        request.headers.get('x-getprospect-signature') ?? ''
      );
      if (!match?.[1] || !match[2])
        return skip('signature_invalid', 401, 'Invalid signature.');
      const [, timestamp, signature] = match;
      if (Math.abs(Date.now() / 1000 - Number(timestamp)) >= 300) {
        return skip('timestamp_invalid', 401, 'Invalid signature timestamp.');
      }
      const raw = Buffer.from(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: registration.data.secret,
          payload: Buffer.concat([Buffer.from(`${timestamp}.`), raw]),
          digest: 'hex',
          signature
        })
      )
        return skip('signature_invalid', 401, 'Invalid signature.');

      let value: unknown;
      try {
        value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('json_invalid', 400, 'Invalid JSON body.');
      }
      const event = envelope.safeParse(value);
      if (!event.success) return skip('envelope_invalid', 400, 'Invalid event envelope.');
      const payload = event.data;
      if (payload.webhook_id !== registration.data.webhookId) {
        return skip('webhook_mismatch', 403, 'Webhook ID does not match the registration.');
      }
      if (
        request.headers.get('x-getprospect-event-id') !== payload.id ||
        request.headers.get('x-getprospect-event-type') !== payload.type
      ) {
        return skip('headers_mismatch', 400, 'Event headers do not match the body.');
      }
      if (payload.type === 'webhook.test') return { events: [], response: ack };
      const supported = eventTypes.find(eventType => eventType === payload.type);
      if (!supported) return skip('event_unsupported', 200, '');
      if (!schemas[supported].safeParse(payload).success) {
        return skip('event_invalid', 400, 'Invalid event data.');
      }
      return {
        events: [{ payload, idempotencyKey: payload.id, matchers: [] }],
        response: ack
      };
    }
  })
  .build();
