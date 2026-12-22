import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import {
  getUpstreamErrorStatus,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { invalid, parse as parseResponse } from '../lib/validation';
import { spec } from '../spec';

const types = ['file.created', 'file.updated', 'file.deleted'] as const;
const eventType = z.enum(types);
const file = z.object({
  fileId: z.string().min(1),
  name: z.string().optional(),
  filePath: z.string().optional(),
  mime: z.string().optional(),
  fileType: z.string().optional(),
  size: z.number().nonnegative().optional(),
  versionInfo: z.object({ id: z.string(), name: z.string().optional() }).nullish()
});
const output = z.object({
  eventId: z.string().min(1),
  occurredAt: z.iso.datetime({ offset: true }),
  ...file.shape
});
const envelope = z.object({
  id: output.shape.eventId,
  created_at: output.shape.occurredAt,
  type: z.string().min(1)
});
const event = envelope.extend({ type: eventType, data: file });
const fingerprint = (token: string) => createHash('sha256').update(token).digest('hex');
const target = z.object({ credential: z.string().regex(/^[a-f0-9]{64}$/) });
const httpsUrl = z.url({ protocol: /^https$/ }).refine(value => {
  const parsed = new URL(value);
  return !parsed.username && !parsed.password && !parsed.hash;
});
const secret = z.string().regex(/^whsec_[A-Za-z0-9+/_=-]+$/);
const hookId = z.string().regex(/^[A-Za-z0-9_-]+$/);
const saved = target.extend({ hookId, endpoint: httpsUrl, secret });
const hook = z.object({
  id: hookId,
  endpoint: httpsUrl,
  secret,
  enabled: z.boolean(),
  events: z.array(z.string())
});
const identifier = (credential: string) => `account:${credential}`;

const matchesConfig = (candidate: z.infer<typeof hook>, endpoint: string) =>
  candidate.enabled &&
  candidate.endpoint === endpoint &&
  candidate.events.length === types.length &&
  types.every(type => candidate.events.includes(type));

export const fileEvents = triggerGroup(spec, {
  key: 'file_events',
  name: 'Media Library File Events',
  eventSchema: event
})
  // Automatic webhook delivery is routed through the saved target subscription.
  .routingMatchers(async () => [])
  .webhook({
    autoRegistration: {
      async webhookTargetList(ctx) {
        if (ctx.input.pageToken !== null)
          throw invalid('ImageKit webhook discovery does not paginate.');
        const client = new Client(ctx.auth);
        const credential = fingerprint(ctx.auth.token);
        try {
          await client.listWebhooks();
        } catch (error) {
          if (getUpstreamErrorStatus(error) === 403) {
            ctx.warn('imagekit_webhook_permission_denied');
            return { targets: [], nextPageToken: null };
          }
          throw error;
        }
        return {
          targets: [
            {
              name: 'ImageKit Media Library',
              webhookTargetIdentifier: identifier(credential),
              webhookTargetPayload: { credential },
              metadata: {},
              targetOwnership: 'single_user'
            }
          ],
          nextPageToken: null
        };
      },
      async webhookRegister(ctx) {
        const selection = target.safeParse(ctx.input.webhookTargetPayload);
        const endpoint = httpsUrl.safeParse(ctx.input.webhookUrl);
        const credential = fingerprint(ctx.auth.token);
        if (
          !endpoint.success ||
          !selection.success ||
          selection.data.credential !== credential ||
          ctx.input.webhookTargetIdentifier !== identifier(credential)
        )
          throw invalid('ImageKit webhook target or HTTPS endpoint is invalid.');
        const client = new Client(ctx.auth);
        const existing = (await client.listWebhooks()).find(
          item => item.endpoint === endpoint.data
        );
        const created = existing ?? (await client.createWebhook(endpoint.data, types));
        const ownId = z.object({ id: hookId }).safeParse(created);
        if (!ownId.success) {
          const found = (await client.listWebhooks()).find(
            item => item.endpoint === endpoint.data
          );
          if (found) await client.deleteWebhook(found.id);
          throw invalid('ImageKit did not return a valid webhook ID.');
        }
        const id = ownId.data.id;
        try {
          const current = parseResponse(hook, await client.getWebhook(id));
          if (current.id !== id || !matchesConfig(current, endpoint.data))
            throw invalid('ImageKit webhook does not match the requested configuration.');
          if (!existing) {
            const response = parseResponse(hook, created);
            if (
              !matchesConfig(response, endpoint.data) ||
              !timingSafeStringEqual(current.secret, response.secret)
            )
              throw invalid('ImageKit webhook create and readback disagree.');
          }
          return {
            webhookRegistrationIdentifier: id,
            webhookRegistrationPayload: {
              hookId: id,
              endpoint: endpoint.data,
              credential,
              secret: current.secret
            }
          };
        } catch (error) {
          if (!existing) await client.deleteWebhook(id);
          throw error;
        }
      },
      async webhookUnregister(ctx) {
        const registration = saved.safeParse(ctx.input.webhookRegistrationPayload);
        if (!registration.success) throw invalid('Invalid saved ImageKit webhook.');
        const { hookId, endpoint, secret, credential } = registration.data;
        const client = new Client(ctx.auth);
        const confirmAbsent = async () => {
          const current = await client.listWebhooks();
          if (
            fingerprint(ctx.auth.token) !== credential ||
            current.some(item => item.id === hookId || item.endpoint === endpoint)
          )
            throw invalid(
              'Could not confirm removal of the ImageKit webhook in its original account.'
            );
        };
        try {
          const current = parseResponse(hook, await client.getWebhook(hookId));
          if (
            current.id !== hookId ||
            current.endpoint !== endpoint ||
            !timingSafeStringEqual(secret, current.secret)
          )
            throw invalid('The ImageKit webhook no longer matches its saved identity.');
          await client.deleteWebhook(hookId);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
          await confirmAbsent();
        }
      }
    },
    async process(ctx) {
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn(`imagekit_webhook_${reason}`);
        return skipWebhook(`imagekit_webhook_${reason}`, { status, headers, body: '' });
      };
      const registration = saved.safeParse(ctx.input.webhookRegistrationPayload);
      if (!registration.success) return skip('registration_invalid', 500);
      const request = ctx.input.request;
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const timestamp = request.headers.get('webhook-timestamp') ?? '';
      const deliveryId = request.headers.get('webhook-id') ?? '';
      const signatures = (request.headers.get('webhook-signature') ?? '').split(/\s+/);
      if (
        !/^\d{1,12}$/.test(timestamp) ||
        !/^[A-Za-z0-9_-]{1,256}$/.test(deliveryId) ||
        !signatures.some(item => /^v1,[A-Za-z0-9+/]{43}=$/.test(item))
      )
        return skip('signature_malformed', 401);
      if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300)
        return skip('timestamp_outside_window', 401);
      const raw = Buffer.from(await request.arrayBuffer());
      const payload = Buffer.concat([Buffer.from(`${deliveryId}.${timestamp}.`), raw]);
      // ImageKit's Standard Webhooks adapter base64-encodes the literal secret before
      // handing it to the verifier, so the HMAC uses the literal bytes including whsec_.
      if (
        !signatures.some(
          signature =>
            /^v1,[A-Za-z0-9+/]{43}=$/.test(signature) &&
            verifyHmacSignature({
              secret: registration.data.secret,
              signature,
              prefix: 'v1,',
              digest: 'base64',
              payload
            })
        )
      )
        return skip('signature_invalid', 401);
      let value: unknown;
      try {
        value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('body_invalid', 400);
      }
      const header = envelope.safeParse(value);
      if (!header.success) return skip('envelope_invalid', 400);
      if (!eventType.safeParse(header.data.type).success)
        return skip('event_unsupported', 200);
      const parsed = event.safeParse(value);
      if (!parsed.success) return skip('payload_invalid', 400);
      // The secret is unique to the saved endpoint; webhook-id and body id are
      // message identifiers, not the webhook configuration ID.
      return {
        events: [{ payload: parsed.data, idempotencyKey: parsed.data.id, matchers: [] }],
        response: { status: 200, body: '' }
      };
    }
  })
  .build();

export const fileTriggers = types.map(type =>
  SlateTrigger.create(spec, {
    key: type.replace('.', '_'),
    name: `File ${type.slice(5, 6).toUpperCase()}${type.slice(6)}`
  })
    .triggerGroup(fileEvents)
    .input(event)
    .output(output)
    .eventAttributes(['fileId', 'fileType'])
    .matches(value => {
      const parsed = event.safeParse(value);
      return parsed.success && parsed.data.type === type;
    })
    .map(async ({ input }) => ({
      type: input.type,
      id: input.id,
      output: { ...input.data, eventId: input.id, occurredAt: input.created_at }
    }))
    .build()
);
