import { randomBytes } from 'node:crypto';
import {
  assertNewPageToken,
  createApiServiceError,
  getUpstreamErrorStatus,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { WebexClient } from '../lib/client';
import { spec } from '../spec';
import { WebexWebhookClient } from './webhook-client';

const id = z.string().regex(/^[A-Za-z0-9_+/=-]{1,512}$/);
const target = z.object({ personId: id });
const httpsUrl = z.url({ protocol: /^https$/ }).refine(value => {
  try {
    const url = new URL(value);
    return !url.username && !url.password && !url.hash;
  } catch {
    return false;
  }
});
const registration = target.extend({
  hookId: id,
  secret: z.string().regex(/^[a-f0-9]{64}$/),
  url: httpsUrl,
  name: z.string().optional()
});
const hookIdentity = z.object({ id });
const hookLocation = hookIdentity.extend({
  targetUrl: z.string(),
  name: z.string().optional(),
  secret: z.string().optional()
});
const hook = hookLocation.extend({
  resource: z.literal('messages'),
  event: z.literal('created'),
  status: z.literal('active'),
  ownedBy: z.literal('creator').optional(),
  filter: z.literal('').nullish()
});
const envelope = z.object({
  id,
  createdBy: id,
  ownedBy: z.string(),
  resource: z.string(),
  event: z.string()
});
const message = z.object({
  id,
  roomId: id,
  personId: id,
  created: z.iso.datetime({ offset: true }),
  roomType: z.string().optional()
});
const output = z.object({
  messageId: id,
  roomId: id,
  personId: id,
  createdAt: message.shape.created,
  roomType: message.shape.roomType
});
const eventSchema = output.extend({ event: z.literal('messages.created') });
const targetKey = (personId: string) => `creator:${personId}`;
const eventId = (messageId: string) => `messages.created:${messageId}`;
const fail = (message: string) => createApiServiceError(message, { reason: 'webex_webhook' });

async function who(token: string) {
  const person = await new WebexClient({ token }).getMe();
  const parsed = target.safeParse({ personId: person.id });
  if (!parsed.success) throw fail('Webex did not return a valid connection identity.');
  return { ...parsed.data, name: person.displayName ?? 'My Webex messages' };
}

function markersAgree(
  value: z.infer<typeof hookLocation>,
  name: string | undefined,
  secret: string
) {
  return (
    (name === undefined || value.name === undefined || value.name === name) &&
    (value.secret === undefined || timingSafeStringEqual(secret, value.secret))
  );
}

async function findAttempt(
  client: WebexWebhookClient,
  url: string,
  name: string,
  secret: string
) {
  const seen = new Set<string>();
  const candidates = new Map<string, unknown>();
  const listSchema = z.object({ items: z.array(hookLocation).max(100) });
  let cursor: string | undefined;
  let detailReads = 0;
  try {
    for (let page = 0; page < 10; page++) {
      const list = await client.list(cursor);
      const parsed = listSchema.safeParse(list.data);
      if (!parsed.success) break;
      for (const listed of parsed.data.items) {
        if (
          listed.targetUrl !== url ||
          !markersAgree(listed, name, secret) ||
          candidates.has(listed.id)
        )
          continue;
        if (++detailReads > 10) break;
        const detail = await client.get(listed.id);
        const location = hookLocation.safeParse(detail);
        if (
          location.success &&
          location.data.id === listed.id &&
          location.data.targetUrl === url &&
          markersAgree(location.data, name, secret) &&
          (listed.name !== undefined ||
            listed.secret !== undefined ||
            location.data.name !== undefined ||
            location.data.secret !== undefined)
        )
          candidates.set(listed.id, detail);
      }
      if (detailReads > 10) break;
      if (list.next === undefined) {
        if (candidates.size === 1) return [...candidates][0]!;
        break;
      }
      assertNewPageToken(seen, list.next, () => fail('Webex repeated a webhook list cursor.'));
      cursor = list.next;
    }
  } catch {
    throw fail(
      'Webex could not reconcile the webhook creation. Check the webhook list before retrying.'
    );
  }
  throw fail(
    'Webex could not identify a unique created webhook. Check the webhook list before retrying.'
  );
}

function verifies(request: Request, raw: Uint8Array, secret: string) {
  const modern = request.headers.get('x-webex-signature');
  if (modern !== null) {
    const candidates = new Map<string, string>();
    for (const pair of modern.split(',')) {
      const match = /^(SHA-256|SHA-512)=([a-f0-9]+)$/.exec(pair.trim());
      if (!match) continue;
      const [, algorithm, signature] = match;
      if (
        !algorithm ||
        !signature ||
        candidates.has(algorithm) ||
        signature.length !== (algorithm === 'SHA-256' ? 64 : 128)
      )
        return false;
      candidates.set(algorithm, signature);
    }
    return [...candidates].some(([name, signature]) =>
      verifyHmacSignature({
        secret,
        signature,
        algorithm: name === 'SHA-256' ? 'sha256' : 'sha512',
        payload: raw,
        digest: 'hex'
      })
    );
  }
  const signature = request.headers.get('x-spark-signature');
  return (
    !!signature &&
    /^[a-f0-9]{40}$/.test(signature) &&
    verifyHmacSignature({ secret, signature, algorithm: 'sha1', payload: raw, digest: 'hex' })
  );
}

export const messageEvents = triggerGroup(spec, {
  key: 'message_events',
  name: 'Webex Message Events',
  description: 'Watch new messages visible to your Webex connection.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken != null)
          throw fail('Webex message targets do not use pagination.');
        try {
          const { personId, name } = await who(ctx.auth.token);
          return {
            targets: [
              {
                webhookTargetIdentifier: targetKey(personId),
                webhookTargetPayload: { personId },
                name,
                metadata: {},
                targetOwnership: 'single_user' as const
              }
            ],
            nextPageToken: null
          };
        } catch (error) {
          if (![403, 404].includes(getUpstreamErrorStatus(error) ?? 0)) throw error;
          return { targets: [], nextPageToken: null, isPartial: true };
        }
      },
      webhookRegister: async ctx => {
        const selected = target.safeParse(ctx.input.webhookTargetPayload);
        const url = registration.shape.url.safeParse(ctx.input.webhookUrl);
        if (!selected.success || !url.success)
          throw fail('Invalid Webex target or HTTPS webhook URL.');
        const { personId } = await who(ctx.auth.token);
        if (
          selected.data.personId !== personId ||
          ctx.input.webhookTargetIdentifier !== targetKey(personId)
        )
          throw fail('The Webex connection no longer matches the message target.');
        const client = new WebexWebhookClient(ctx.auth.token);
        const secret = randomBytes(32).toString('hex');
        const name = `New Webex message ${randomBytes(12).toString('hex')}`;
        let created: unknown;
        try {
          created = await client.create(url.data, secret, name);
        } catch (error) {
          const status = getUpstreamErrorStatus(error);
          if (status !== undefined && status >= 400 && status < 500 && status !== 408)
            throw error;
        }
        const locator = hookIdentity.safeParse(created);
        const recovered = locator.success
          ? undefined
          : await findAttempt(client, url.data, name, secret);
        const hookId = recovered?.[0] ?? (locator.success ? locator.data.id : undefined);
        if (!hookId) throw fail('Webex did not return a usable webhook ID.');
        try {
          const values = recovered ? [recovered[1]] : [created, await client.get(hookId)];
          for (const value of values) {
            const parsed = hook.safeParse(value);
            if (
              !parsed.success ||
              parsed.data.id !== hookId ||
              parsed.data.targetUrl !== url.data ||
              !markersAgree(parsed.data, name, secret)
            )
              throw fail('Webex did not confirm the requested webhook configuration.');
          }
          return {
            webhookRegistrationIdentifier: hookId,
            webhookRegistrationPayload: { personId, hookId, secret, url: url.data, name }
          };
        } catch (error) {
          await client.delete(hookId);
          throw error;
        }
      },
      webhookUnregister: async ctx => {
        const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
        if (!saved.success) throw fail('Invalid saved Webex webhook registration.');
        if ((await who(ctx.auth.token)).personId !== saved.data.personId)
          throw fail('The Webex connection does not own this webhook.');
        const client = new WebexWebhookClient(ctx.auth.token);
        // A different OAuth app for this person may not see this hook. Neither GET/DELETE
        // 404 nor a list scoped to that app establishes that the saved hook was removed.
        const current = await client.get(saved.data.hookId);
        const existing = hook
          .extend({ status: z.enum(['active', 'inactive']) })
          .safeParse(current);
        if (
          !existing.success ||
          existing.data.id !== saved.data.hookId ||
          existing.data.targetUrl !== saved.data.url ||
          !markersAgree(existing.data, saved.data.name, saved.data.secret)
        )
          throw fail('The current Webex webhook does not match the saved registration.');
        await client.delete(saved.data.hookId);
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (code: string, status: number) => {
        const reason = `webex_webhook_${code}`;
        if (status >= 400) ctx.warn({ reason, message: 'Webex delivery rejected.' });
        else ctx.info({ reason, message: 'Webex event ignored.' });
        return skipWebhook(reason, {
          status,
          body: '',
          ...(status === 405 && { headers: { Allow: 'POST' } })
        });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_not_allowed', 405);
      const raw = new Uint8Array(await request.arrayBuffer());
      if (!verifies(request, raw, saved.data.secret)) return skip('signature_invalid', 401);
      let value: unknown;
      try {
        value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('json_invalid', 400);
      }
      const body = envelope.safeParse(value);
      if (!body.success) return skip('envelope_invalid', 400);
      if (
        body.data.id !== saved.data.hookId ||
        body.data.createdBy !== saved.data.personId ||
        body.data.ownedBy !== 'creator'
      )
        return skip('identity_mismatch', 403);
      if (body.data.resource !== 'messages' || body.data.event !== 'created')
        return skip('event_unsupported', 200);
      const data = z.object({ data: message }).safeParse(value);
      if (!data.success) return skip('payload_invalid', 400);
      const m = data.data.data;
      return {
        events: [
          {
            payload: {
              event: 'messages.created',
              messageId: m.id,
              roomId: m.roomId,
              personId: m.personId,
              createdAt: m.created,
              roomType: m.roomType
            },
            // Creation occurs once per message. Webex has no signed delivery timestamp here.
            idempotencyKey: eventId(m.id),
            matchers: []
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => []) // Automatic groups route by saved target subscription.
  .build();

export const messageCreated = SlateTrigger.create(spec, {
  key: 'message_created',
  name: 'Message Created'
})
  .triggerGroup(messageEvents)
  .input(eventSchema)
  .output(output)
  .eventAttributes(['messageId', 'roomId', 'personId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { event, ...message } }) => ({
    type: event,
    id: eventId(message.messageId),
    output: message
  }))
  .build();
