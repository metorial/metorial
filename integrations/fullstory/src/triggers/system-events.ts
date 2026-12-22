import { randomBytes } from 'node:crypto';
import { ServiceError } from '@lowerdeck/error';
import {
  assertNewPageToken,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { fullStoryServiceError } from '../lib/errors';
import { spec } from '../spec';

let orgIdSchema = z.string().regex(/^[A-Za-z0-9_-]+$/);
let target = z.object({ orgId: orgIdSchema });
let httpsUrl = z.url({ protocol: /^https$/ }).refine(value => {
  let url = new URL(value);
  return !url.username && !url.password && !url.hash;
});
let registration = target.extend({
  endpointId: z.string().min(1),
  url: httpsUrl,
  secret: z.string().regex(/^[a-f0-9]{64}$/),
  eventNames: z.array(z.literal('note.created')).length(1)
});
let note = z.object({
  id: z.string().min(1),
  author: z.string(),
  text: z.string(),
  created: z.string().optional(),
  sessionUrl: z.string().optional(),
  userUrl: z.string().optional(),
  shareLink: z.string().optional(),
  notedTime: z.string().optional()
});
let envelope = z.object({ eventName: z.string(), version: z.int() });
let noteEvent = target.extend({ eventName: z.literal('note.created'), data: note });
let eventNames = ['note.created'] as const;
let idFor = (value: z.infer<typeof noteEvent>) =>
  JSON.stringify([value.orgId, value.eventName, value.data.id]);
let status = (error: unknown) =>
  error instanceof ServiceError ? error.data.upstreamStatus : undefined;
let canManage = (role: string) => role === 'ADMIN' || role === 'ARCHITECT';
let availableEvents = async (client: Client) => {
  let definitions = await client.listWebhookEventTypes();
  return eventNames.filter(name =>
    definitions.some(
      definition => definition.eventName === name && !definition.hasSubcategories
    )
  );
};

let verifyMissingEndpoint = async (client: Client, id: string, originalError: unknown) => {
  let paginationToken: string | undefined;
  let tokens = new Set<string>();
  for (let count = 0; count < 10; count++) {
    let result = await client.listWebhookEndpoints({
      limit: 100,
      paginationToken,
      verifyResponse: true
    });
    if (result.endpoints.some(endpoint => endpoint.endpointId === id)) throw originalError;
    paginationToken = result.nextPaginationToken;
    if (!paginationToken) return;
    assertNewPageToken(tokens, paginationToken, () =>
      fullStoryServiceError('Fullstory repeated a webhook endpoint page token.')
    );
  }
  throw fullStoryServiceError(
    'Could not confirm webhook removal within ten Fullstory endpoint pages.'
  );
};

let signatureParts = (header: string | null) => {
  let parts = header?.split(',');
  if (parts?.length !== 3) return null;
  let values = new Map(
    parts.map(part => {
      let [key, value] = part.trim().split(':');
      return [key, value];
    })
  );
  let orgId = values.get('o');
  let timestamp = values.get('t');
  let signature = values.get('v');
  if (
    !orgId ||
    !orgIdSchema.safeParse(orgId).success ||
    !timestamp ||
    !/^[1-9]\d{0,12}$/.test(timestamp) ||
    !signature ||
    !/^[A-Za-z0-9+/]{43}=$/.test(signature) ||
    parts.some(part => part.indexOf(':') !== part.lastIndexOf(':'))
  )
    return null;
  return { orgId, timestamp, signature };
};

export let systemEvents = triggerGroup(spec, {
  key: 'system_events',
  name: 'System Events',
  description: 'Watch for notes created in Fullstory.',
  eventSchema: noteEvent
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw fullStoryServiceError('Invalid Fullstory target page.');
        let client = new Client(ctx.auth);
        try {
          let { orgId, role } = await client.getWebhookOrganization();
          if (!canManage(role) || !(await availableEvents(client)).length) {
            return { targets: [], nextPageToken: null };
          }
          return {
            targets: [
              {
                webhookTargetIdentifier: orgId,
                webhookTargetPayload: { orgId },
                name: `Fullstory organization ${orgId}`,
                metadata: { orgId },
                targetOwnership: 'multi_user' as const
              }
            ],
            nextPageToken: null
          };
        } catch (error) {
          if (status(error) === 403 || status(error) === 404) {
            return { targets: [], nextPageToken: null };
          }
          throw error;
        }
      },
      webhookRegister: async ctx => {
        let { orgId } = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Fullstory webhook target.'
        );
        let url = parseWithServiceError(
          httpsUrl,
          ctx.input.webhookUrl,
          'Fullstory needs an HTTPS webhook URL.'
        );
        let client = new Client(ctx.auth);
        let identity = await client.getWebhookOrganization();
        if (
          orgId !== ctx.input.webhookTargetIdentifier ||
          identity.orgId !== orgId ||
          !canManage(identity.role)
        ) {
          throw fullStoryServiceError(
            'The API key cannot manage webhooks for the selected Fullstory organization.'
          );
        }
        let names = await availableEvents(client);
        if (!names.length)
          throw fullStoryServiceError(
            'This Fullstory organization has no supported webhook events.'
          );
        let secret = randomBytes(32).toString('hex');
        let endpoint = await client.createWebhookEndpoint(
          { url, secret, eventTypes: names.map(eventName => ({ eventName })) },
          { requireExplicitEnabled: true }
        );
        if (
          !endpoint.endpointId ||
          endpoint.url !== url ||
          !endpoint.enabled ||
          endpoint.eventTypes.length !== names.length ||
          !names.every(name =>
            endpoint.eventTypes.some(type => type.eventName === name && !type.subcategory)
          )
        ) {
          if (endpoint.endpointId) await client.deleteWebhookEndpoint(endpoint.endpointId);
          throw fullStoryServiceError(
            'Fullstory did not create the requested webhook configuration.'
          );
        }
        return {
          webhookRegistrationIdentifier: endpoint.endpointId,
          webhookRegistrationPayload: {
            orgId,
            endpointId: endpoint.endpointId,
            url,
            secret,
            eventNames: names
          }
        };
      },
      webhookUnregister: async ctx => {
        let saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Fullstory webhook.'
        );
        let client = new Client(ctx.auth);
        let identity = await client.getWebhookOrganization();
        if (identity.orgId !== saved.orgId || !canManage(identity.role)) {
          throw fullStoryServiceError(
            'The API key cannot remove webhooks for this Fullstory organization.'
          );
        }
        try {
          let endpoint = await client.getWebhookEndpoint(saved.endpointId);
          if (endpoint.endpointId !== saved.endpointId || endpoint.url !== saved.url) {
            throw fullStoryServiceError(
              'The Fullstory endpoint no longer matches the saved webhook.'
            );
          }
          await client.deleteWebhookEndpoint(saved.endpointId);
        } catch (error) {
          if (status(error) !== 404) throw error;
          await verifyMissingEndpoint(client, saved.endpointId, error);
        }
      }
    },
    process: async ctx => {
      let reject = (reason: string, status: number, headers?: Record<string, string>) => {
        let code = `fullstory_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      let saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('invalid_registration', 500);
      let request = ctx.input.request;
      if (request.method !== 'POST') return reject('invalid_method', 405, { Allow: 'POST' });
      let parts = signatureParts(request.headers.get('Fullstory-Signature'));
      if (!parts) return reject('signature_invalid', 401);
      if (Math.abs(Math.floor(Date.now() / 1000) - Number(parts.timestamp)) > 300) {
        return reject('timestamp_outside_window', 401);
      }
      let raw = Buffer.from(await request.arrayBuffer());
      let signed = Buffer.concat([raw, Buffer.from(`:${parts.orgId}:${parts.timestamp}`)]);
      if (
        !verifyHmacSignature({
          secret: saved.data.secret,
          signature: parts.signature,
          payload: signed,
          digest: 'base64'
        })
      ) {
        return reject('signature_invalid', 401);
      }
      if (parts.orgId !== saved.data.orgId) return reject('organization_mismatch', 403);
      let value: unknown;
      try {
        value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return reject('invalid_json', 400);
      }
      let kind = envelope.safeParse(value);
      if (!kind.success) return reject('invalid_envelope', 400);
      if (
        kind.data.version !== 1 ||
        !saved.data.eventNames.some(name => name === kind.data.eventName)
      ) {
        return reject('unsupported_event', 200);
      }
      let parsed = noteEvent.safeParse({
        ...(value as Record<string, unknown>),
        orgId: parts.orgId
      });
      if (!parsed.success) return reject('invalid_event', 400);
      return {
        events: [{ payload: parsed.data, matchers: [], idempotencyKey: idFor(parsed.data) }],
        response: { status: 200, body: '' }
      };
    }
  })
  // Verified automatic registrations route by organization target subscriptions.
  .routingMatchers(async () => [])
  .build();

export let noteCreated = SlateTrigger.create(spec, {
  key: 'note_created',
  name: 'Note Created',
  description: 'A note was created on a Fullstory session.'
})
  .triggerGroup(systemEvents)
  .input(noteEvent)
  .output(note.extend(target.shape))
  .eventAttributes(['orgId', 'id'])
  .matches(value => noteEvent.safeParse(value).success)
  .map(async ({ input }) => ({
    type: input.eventName,
    id: idFor(input),
    output: { ...input.data, orgId: input.orgId }
  }))
  .build();
