import {
  createApiServiceError,
  createHmacSignature,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { GranolaClient } from '../lib/client';
import { spec } from '../spec';

const eventTypes = ['note.access_granted', 'note.edited', 'note.generated'] as const;
const eventType = z.enum(eventTypes);
const eventId = z.string().regex(/^[A-Za-z0-9_-]+$/);
const endpointId = z.string().regex(/^whe_[A-Za-z0-9]{14}$/);
const scope = z.enum(['personal', 'public', 'personal_and_public', 'workspace']);
const selectionSchema = z.object({
  scope: scope
    .describe(
      'Choose the note scope supported by your Granola API key. Use Workspace for a workspace key.'
    )
    .meta({ title: 'Granola webhook scope' })
});
const requestedScopes = (value: z.infer<typeof scope>) =>
  value === 'personal_and_public' ? ['personal', 'public'] : [value];
const targetIdentifier = (value: z.infer<typeof scope>) => `notes:${value}`;
const httpsUrl = z.url({ protocol: /^https$/ }).refine(value => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return !url.username && !url.password && !url.hash;
});
const signingSecret = z
  .string()
  .regex(/^whsec_[A-Za-z0-9+/]+={0,2}$/)
  .refine(value => {
    const key = value.slice('whsec_'.length);
    const bytes = Buffer.from(key, 'base64');
    return (
      bytes.length >= 24 &&
      bytes.toString('base64').replace(/=+$/, '') === key.replace(/=+$/, '')
    );
  });
const endpoint = z.object({
  id: endpointId,
  object: z.literal('webhook_endpoint'),
  url: httpsUrl,
  url_redacted: z.boolean(),
  events: z.array(z.string()),
  scopes: z.array(z.string()),
  folder_ids: z.array(z.string()),
  enabled: z.boolean()
});
// Both endpoint responses require these fields in the API reference even
// though the short webhook guide omits url_redacted and folder_ids.
const endpointList = z.object({ webhook_endpoints: z.array(endpoint) });
const createdEndpoint = endpoint.extend({ signing_secret: signingSecret });
const registration = z.object({
  endpointId,
  signingSecret,
  keyTag: z.string().regex(/^[0-9a-f]{64}$/)
});
const deletion = z.object({
  id: endpointId,
  object: z.literal('webhook_endpoint'),
  deleted: z.literal(true)
});
const envelope = z.object({
  event_id: eventId,
  event_type: z.string().min(1)
});
const changedFields = z.array(z.string().min(1)).min(1);
const eventSchema = envelope.extend({
  event_type: eventType,
  note_id: z.string().regex(/^not_[A-Za-z0-9]{14}$/),
  occurred_at: z.iso.datetime({ offset: true }),
  data: z.object({ changed_fields: changedFields }).optional()
});
const outputSchema = z.object({
  noteId: eventSchema.shape.note_id,
  occurredAt: eventSchema.shape.occurred_at,
  changedFields: changedFields.optional()
});

const keyBytes = (secret: string) => Buffer.from(secret.slice('whsec_'.length), 'base64');
// A per-endpoint tag confirms that a negative list result came from the creating key.
// It is not a bearer credential and is never used to prevent another authorized key from deleting.
const tagKey = (token: string, secret: string) =>
  createHmacSignature({
    secret: keyBytes(secret),
    payload: `granola-cleanup:${token}`,
    digest: 'hex'
  });
const error = (message: string) => createApiServiceError(message);
const sameValues = (actual: string[], expected: readonly string[]) =>
  actual.length === expected.length && expected.every(item => actual.includes(item));
const listEndpoints = async (client: GranolaClient) =>
  parseWithServiceError(
    endpointList,
    await client.listWebhookEndpoints(),
    'Granola returned an invalid webhook endpoint list.'
  ).webhook_endpoints;
const removeEndpoint = async (client: GranolaClient, id: string) => {
  const deleted = parseWithServiceError(
    deletion,
    await client.deleteWebhookEndpoint(id),
    'Granola did not confirm webhook removal.'
  );
  if (deleted.id !== id) throw error('Granola confirmed removal of a different webhook.');
};

export const noteEvents = triggerGroup(spec, {
  key: 'note_events',
  name: 'Meeting Note Events',
  selectionSchema,
  eventSchema
})
  // The runtime routes to the subscription for this automatic endpoint.
  .routingMatchers(async () => [])
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw error('Granola webhook discovery has no page token.');
        const selected = parseWithServiceError(
          selectionSchema,
          ctx.input.selection,
          'Select a webhook scope supported by your Granola API key.'
        );
        try {
          await listEndpoints(new GranolaClient(ctx.auth));
        } catch (failure) {
          if (getUpstreamErrorStatus(failure) === 404)
            return { targets: [], nextPageToken: null };
          throw failure;
        }
        return {
          targets: [
            {
              webhookTargetIdentifier: targetIdentifier(selected.scope),
              webhookTargetPayload: selected,
              name: 'Granola meeting notes',
              metadata: selected,
              targetOwnership: 'single_user' as const
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const selected = parseWithServiceError(
          selectionSchema,
          ctx.input.selection,
          'Select a webhook scope supported by your Granola API key.'
        );
        const target = selectionSchema.safeParse(ctx.input.webhookTargetPayload);
        const url = httpsUrl.safeParse(ctx.input.webhookUrl);
        if (
          !target.success ||
          target.data.scope !== selected.scope ||
          ctx.input.webhookTargetIdentifier !== targetIdentifier(selected.scope) ||
          !url.success
        )
          throw error('The Granola webhook target or HTTPS receiver URL is invalid.');

        const receiver = new URL(url.data).href;
        const scopes = requestedScopes(selected.scope);
        const client = new GranolaClient(ctx.auth);
        const isReceiver = (item: z.infer<typeof endpoint>) =>
          !item.url_redacted && new URL(item.url).href === receiver;
        const existing = await listEndpoints(client);
        const existingIds = new Set(existing.map(item => item.id.toLowerCase()));
        if (existing.some(isReceiver))
          throw error(
            'A Granola webhook already uses this receiver. Remove the old endpoint in Granola before retrying setup.'
          );

        let issuedId: string | undefined;
        try {
          const response = await client.createWebhookEndpoint({
            url: receiver,
            events: [...eventTypes],
            scopes
          });
          const parsedId = z.object({ id: endpointId }).safeParse(response);
          if (parsedId.success) issuedId = parsedId.data.id;
          if (issuedId && existingIds.has(issuedId.toLowerCase()))
            throw error('Granola returned an existing webhook ID instead of a new endpoint.');

          const created = parseWithServiceError(
            createdEndpoint,
            response,
            'Granola returned an invalid webhook creation response.'
          );
          const isExpected = (item: z.infer<typeof endpoint>) =>
            isReceiver(item) &&
            item.enabled &&
            item.folder_ids.length === 0 &&
            sameValues(item.scopes, scopes) &&
            sameValues(item.events, eventTypes);
          const [listed, duplicate] = (await listEndpoints(client)).filter(isReceiver);
          if (
            !isExpected(created) ||
            !listed ||
            duplicate ||
            listed.id !== created.id ||
            !isExpected(listed)
          )
            throw error(
              'Granola did not enable the requested webhook URL, scope, and events.'
            );

          return {
            webhookRegistrationIdentifier: created.id,
            webhookRegistrationPayload: {
              endpointId: created.id,
              signingSecret: created.signing_secret,
              keyTag: tagKey(ctx.auth.token, created.signing_secret)
            }
          };
        } catch (failure) {
          // A timeout or response failure does not prove that the POST did not
          // commit. Never recover the one-time signing secret from a list row.
          const after = await listEndpoints(client);
          const [match, duplicate] = after.filter(isReceiver);
          const origin = new URL(receiver).origin;
          const ambiguous = after.some(
            item =>
              !existingIds.has(item.id.toLowerCase()) &&
              item.url_redacted &&
              new URL(item.url).origin === origin
          );
          if (
            ambiguous ||
            duplicate ||
            (match &&
              (existingIds.has(match.id.toLowerCase()) || (issuedId && issuedId !== match.id)))
          ) {
            throw error(
              'Granola webhook creation failed and the new endpoint could not be identified unambiguously. Check the Granola webhook list before retrying setup.'
            );
          }
          if (match) await removeEndpoint(client, match.id);
          throw failure;
        }
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'The saved Granola webhook registration is invalid.'
        );
        const client = new GranolaClient(ctx.auth);
        const creator = timingSafeStringEqual(
          saved.keyTag,
          tagKey(ctx.auth.token, saved.signingSecret)
        );
        const visible = async () =>
          (await listEndpoints(client)).some(item => item.id === saved.endpointId);
        if (!(await visible())) {
          if (creator) return;
          throw error('This Granola key cannot confirm whether the webhook still exists.');
        }
        try {
          await removeEndpoint(client, saved.endpointId);
        } catch (failure) {
          if (getUpstreamErrorStatus(failure) !== 404) throw failure;
          if (!creator || (await visible())) throw failure;
        }
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `granola_webhook_${reason}`;
        if (status === 200) ctx.info(code);
        else ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });

      const id = request.headers.get('webhook-id');
      const timestamp = request.headers.get('webhook-timestamp');
      const signatures = (request.headers.get('webhook-signature') ?? '')
        .split(' ')
        .filter(value => /^v1,[A-Za-z0-9+/]{43}=$/.test(value));
      if (
        !id ||
        !eventId.safeParse(id).success ||
        !timestamp ||
        !/^\d{1,12}$/.test(timestamp) ||
        !signatures.length
      )
        return skip('signature_invalid', 401);
      if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300)
        return skip('timestamp_outside_window', 401);

      let raw: Uint8Array;
      try {
        raw = new Uint8Array(await request.arrayBuffer());
      } catch {
        return skip('body_invalid', 400);
      }
      const signed = Buffer.concat([Buffer.from(`${id}.${timestamp}.`), raw]);
      const key = keyBytes(saved.data.signingSecret);
      if (
        !signatures.some(signature =>
          verifyHmacSignature({
            secret: key,
            payload: signed,
            digest: 'base64',
            prefix: 'v1,',
            signature
          })
        )
      )
        return skip('signature_invalid', 401);

      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('body_invalid', 400);
      }
      const parsed = envelope.safeParse(body);
      if (!parsed.success) return skip('payload_invalid', 400);
      // Granola provides no endpoint ID on deliveries. The per-endpoint secret
      // binds the receiver, and Granola requires the signed ID to equal event_id.
      if (parsed.data.event_id !== id) return skip('identity_mismatch', 403);
      if (!eventType.safeParse(parsed.data.event_type).success)
        return skip('event_unsupported', 200);
      const event = eventSchema.safeParse(body);
      if (!event.success || (event.data.event_type === 'note.edited' && !event.data.data))
        return skip('payload_invalid', 400);

      return {
        events: [{ payload: event.data, matchers: [], idempotencyKey: id }],
        response: { status: 200, body: '' }
      };
    }
  })
  .build();

const noteTrigger = (key: string, name: string, type: z.infer<typeof eventType>) => {
  const input = eventSchema.extend({
    event_type: z.literal(type),
    data:
      type === 'note.edited'
        ? z.object({ changed_fields: changedFields })
        : eventSchema.shape.data
  });
  return SlateTrigger.create(spec, { key, name })
    .triggerGroup(noteEvents)
    .input(input)
    .output(outputSchema)
    .eventAttributes(['noteId', 'changedFields'])
    .matches(payload => input.safeParse(payload).success)
    .map(async ctx => ({
      type,
      id: ctx.input.event_id,
      output: {
        noteId: ctx.input.note_id,
        occurredAt: ctx.input.occurred_at,
        changedFields: ctx.input.data?.changed_fields
      }
    }))
    .build();
};

export const noteGenerated = noteTrigger('note_generated', 'Note Generated', 'note.generated');
export const noteEdited = noteTrigger('note_edited', 'Note Edited', 'note.edited');
export const noteAccessGranted = noteTrigger(
  'note_access_granted',
  'Note Access Granted',
  'note.access_granted'
);
