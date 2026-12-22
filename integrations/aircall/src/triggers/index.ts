import { createHash, randomBytes } from 'node:crypto';
import {
  getUpstreamErrorStatus,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { type AircallAuth, Client } from '../lib/client';
import { fail, id, nativeCallId, parseNativeJson, text } from '../lib/contracts';
import { spec } from '../spec';
import { AircallWebhookClient, hookId } from './webhook-client';

const events = ['call.answered', 'call.ended'] as const;
const eventName = z.enum(events);
const target = z.object({
  identity: z.string().regex(/^(oauth:\d+:\d+|basic:[a-f0-9]{64})$/)
});
const token = z.string().min(1).max(1024);
const httpsUrl = z.url({ protocol: /^https$/ }).refine(value => {
  try {
    const url = new URL(value);
    return !url.username && !url.password && !url.hash;
  } catch {
    return false;
  }
});
const registration = target.extend({
  hookId,
  token,
  url: httpsUrl,
  name: z.string().optional()
});
const hookIdentity = z.object({ webhook_id: hookId });
const hookLocation = hookIdentity.extend({
  url: z.string(),
  custom_name: z.string().nullish()
});
const hook = hookLocation.extend({
  events: z.array(z.string()),
  active: z.boolean(),
  token
});
const receipt = z.object({ webhook: hook });
const hookList = z.object({
  webhooks: z.array(hookIdentity).max(50),
  meta: z.object({ current_page: z.int().positive(), next_page_link: z.string().nullable() })
});
const envelope = z.object({
  resource: z.string(),
  event: z.string(),
  token,
  timestamp: z.int().nonnegative()
});
const call = z.object({
  id: z.union([z.int().positive(), z.string().regex(/^[1-9]\d{0,18}$/)]),
  direction: z.enum(['inbound', 'outbound']),
  status: z.string().min(1),
  duration: z.int().nonnegative().nullish(),
  started_at: z.int().nonnegative().nullish(),
  answered_at: z.int().nonnegative().nullish(),
  ended_at: z.int().nonnegative().nullish(),
  number: z.object({ id: z.int().positive() }).nullish(),
  user: z.object({ id: z.int().positive() }).nullish()
});
const eventSchema = z.object({
  event: eventName,
  callId: z.string().regex(/^[1-9]\d{0,18}$/),
  direction: call.shape.direction,
  status: call.shape.status,
  timestamp: z.int().nonnegative(),
  durationSeconds: z.int().nonnegative().nullable(),
  startedAt: z.int().nonnegative().nullable(),
  answeredAt: z.int().nonnegative().nullable(),
  endedAt: z.int().nonnegative().nullable(),
  numberId: z.int().positive().nullable(),
  userId: z.int().positive().nullable()
});

async function resolveTarget(auth: AircallAuth) {
  const client = new Client(auth);
  if (auth.authType === 'bearer') {
    const installation = await client.getIntegration();
    return {
      identity: `oauth:${id(installation.company_id)}:${id(installation.id)}`,
      name: text(installation.name, 'Integration name')
    };
  }
  const company = await client.getCompany();
  // The Basic company response has no ID; bind to the verified API key ID, not its secret.
  const apiId = Buffer.from(auth.token, 'base64').toString('utf8').split(':')[0]!;
  return {
    identity: `basic:${createHash('sha256').update(apiId).digest('hex')}`,
    name: text(company.name, 'Company name')
  };
}

async function confirmAbsent(client: AircallWebhookClient, id: string, original: unknown) {
  for (let page = 1; page <= 3; page++) {
    const list = hookList.safeParse(await client.list(page));
    if (
      !list.success ||
      list.data.meta.current_page !== page ||
      list.data.webhooks.some(hook => hook.webhook_id === id)
    )
      throw original;
    if (!list.data.meta.next_page_link) return;
  }
  throw original;
}

async function remove(client: AircallWebhookClient, id: string, mayConfirmAbsent = true) {
  try {
    await client.delete(id);
  } catch (error) {
    if (!mayConfirmAbsent || getUpstreamErrorStatus(error) !== 404) throw error;
    await confirmAbsent(client, id, error);
  }
}

function matchesConfig(value: z.infer<typeof hook>, id: string, url: string, name: string) {
  return (
    value.webhook_id === id &&
    value.url === url &&
    (value.custom_name == null || value.custom_name === name) &&
    value.active &&
    value.events.length === events.length &&
    events.every(event => value.events.includes(event))
  );
}

async function reconcileCreate(client: AircallWebhookClient, url: string, name: string) {
  const candidates = new Map<string, unknown>();
  const listSchema = hookList.extend({ webhooks: z.array(hookLocation).max(50) });
  let detailReads = 0;
  let exhausted = false;
  try {
    for (let page = 1; page <= 3; page++) {
      const list = listSchema.safeParse(await client.list(page));
      if (!list.success || list.data.meta.current_page !== page) break;
      for (const listed of list.data.webhooks) {
        if (listed.url !== url || (listed.custom_name != null && listed.custom_name !== name))
          continue;
        if (candidates.has(listed.webhook_id)) continue;
        // The API documents custom_name, but its list examples omit it; check exact URL candidates.
        if (++detailReads > 10) break;
        const detail = await client.get(listed.webhook_id);
        const location = z.object({ webhook: hookLocation }).safeParse(detail);
        if (
          location.success &&
          location.data.webhook.webhook_id === listed.webhook_id &&
          location.data.webhook.url === url &&
          (location.data.webhook.custom_name ?? listed.custom_name) === name
        )
          candidates.set(listed.webhook_id, detail);
      }
      if (detailReads > 10) break;
      if (list.data.meta.next_page_link === null) {
        exhausted = true;
        break;
      }
    }
  } catch {
    return fail(
      'Aircall could not reconcile the webhook creation. Check the webhook list before retrying.'
    );
  }
  if (!exhausted || candidates.size !== 1)
    return fail(
      'Aircall could not identify a unique created webhook. Check the webhook list before retrying.'
    );
  const [id, detail] = [...candidates][0]!;
  const parsed = receipt.safeParse(detail);
  if (parsed.success && matchesConfig(parsed.data.webhook, id, url, name))
    return parsed.data.webhook;
  await remove(client, id);
  return fail('Aircall returned an invalid recovered webhook; it was removed.');
}

const eventId = (payload: z.infer<typeof eventSchema>) => `${payload.event}:${payload.callId}`;
export const callEvents = triggerGroup(spec, {
  key: 'call_events',
  name: 'Aircall Call Events',
  description: 'Watch answered calls and finalized call records.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken != null) fail('Aircall call targets do not use pagination.');
        try {
          const { identity, name } = await resolveTarget(ctx.auth);
          return {
            targets: [
              {
                webhookTargetIdentifier: identity,
                webhookTargetPayload: { identity },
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
          return fail('Invalid Aircall target or HTTPS webhook URL.');
        const { identity } = await resolveTarget(ctx.auth);
        if (
          selected.data.identity !== identity ||
          ctx.input.webhookTargetIdentifier !== identity
        )
          return fail('The Aircall connection no longer matches the call target.');
        const client = new AircallWebhookClient(ctx.auth);
        const name = `Call events ${randomBytes(12).toString('hex')}`;
        let created: unknown;
        try {
          created = await client.create(url.data, events, name);
        } catch (error) {
          const status = getUpstreamErrorStatus(error);
          if (status !== undefined && status >= 400 && status < 500 && status !== 408)
            throw error;
        }
        const locator = z.object({ webhook: hookIdentity }).safeParse(created);
        if (!locator.success) {
          const recovered = await reconcileCreate(client, url.data, name);
          return {
            webhookRegistrationIdentifier: recovered.webhook_id,
            webhookRegistrationPayload: {
              identity,
              hookId: recovered.webhook_id,
              url: url.data,
              token: recovered.token,
              name
            }
          };
        }
        const id = locator.data.webhook.webhook_id;
        try {
          const first = receipt.safeParse(created);
          const readback = receipt.safeParse(await client.get(id));
          if (
            !first.success ||
            !readback.success ||
            [first.data.webhook, readback.data.webhook].some(
              value => !matchesConfig(value, id, url.data, name)
            ) ||
            !timingSafeStringEqual(first.data.webhook.token, readback.data.webhook.token)
          )
            return fail('Aircall did not confirm the requested webhook configuration.');
          return {
            webhookRegistrationIdentifier: id,
            webhookRegistrationPayload: {
              identity,
              hookId: id,
              url: url.data,
              token: first.data.webhook.token,
              name
            }
          };
        } catch (error) {
          await remove(client, id);
          throw error;
        }
      },
      webhookUnregister: async ctx => {
        const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
        if (!saved.success) return fail('Invalid saved Aircall webhook registration.');
        const { identity } = await resolveTarget(ctx.auth);
        const sameIdentity = identity === saved.data.identity;
        const rotatedBasic =
          !sameIdentity &&
          identity.startsWith('basic:') &&
          saved.data.identity.startsWith('basic:');
        if (!sameIdentity && !rotatedBasic)
          return fail('The Aircall connection does not own this webhook.');
        const client = new AircallWebhookClient(ctx.auth);
        let current: unknown;
        try {
          current = await client.get(saved.data.hookId);
        } catch (error) {
          if (!sameIdentity || getUpstreamErrorStatus(error) !== 404) throw error;
          return confirmAbsent(client, saved.data.hookId, error);
        }
        const parsed = receipt.safeParse(current);
        if (
          !parsed.success ||
          parsed.data.webhook.webhook_id !== saved.data.hookId ||
          (rotatedBasic &&
            (parsed.data.webhook.url !== saved.data.url ||
              (saved.data.name !== undefined &&
                parsed.data.webhook.custom_name != null &&
                parsed.data.webhook.custom_name !== saved.data.name))) ||
          !timingSafeStringEqual(saved.data.token, parsed.data.webhook.token)
        )
          return fail('The current Aircall webhook does not match the saved registration.');
        await remove(client, saved.data.hookId, sameIdentity);
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (code: string, status: number) => {
        const reason = `aircall_webhook_${code}`;
        if (status >= 400) ctx.warn({ reason, message: 'Aircall delivery rejected.' });
        else ctx.info({ reason, message: 'Aircall event ignored.' });
        return skipWebhook(reason, {
          status,
          body: '',
          ...(status === 405 && { headers: { Allow: 'POST' } })
        });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_not_allowed', 405);
      let raw: unknown;
      try {
        raw = parseNativeJson(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return skip('json_invalid', 400);
      }
      const supplied = token.safeParse(
        z.object({ token: z.unknown() }).safeParse(raw).data?.token
      );
      // The per-hook token is Aircall's documented sender and registration identity.
      // Aircall does not sign the body or publish a timestamp replay guarantee.
      if (!supplied.success || !timingSafeStringEqual(saved.data.token, supplied.data))
        return skip('token_invalid', 401);
      const body = envelope.safeParse(raw);
      if (!body.success) return skip('envelope_invalid', 400);
      const event = eventName.safeParse(body.data.event);
      if (!event.success) return skip('event_unsupported', 200);
      if (body.data.resource !== 'call') return skip('resource_mismatch', 403);
      const data = z.object({ data: call }).safeParse(raw);
      if (!data.success) return skip('payload_invalid', 400);
      const c = data.data.data;
      let callId: string;
      try {
        callId = nativeCallId(c.id);
      } catch {
        return skip('payload_invalid', 400);
      }
      const payload = {
        event: event.data,
        callId,
        direction: c.direction,
        status: c.status,
        timestamp: body.data.timestamp,
        durationSeconds: c.duration ?? null,
        startedAt: c.started_at ?? null,
        answeredAt: c.answered_at ?? null,
        endedAt: c.ended_at ?? null,
        numberId: c.number?.id ?? null,
        userId: c.user?.id ?? null
      };
      return {
        events: [{ payload, idempotencyKey: eventId(payload), matchers: [] }],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => []) // Automatic groups route by saved target subscription.
  .build();

export const callTriggers = events.map(event =>
  SlateTrigger.create(spec, {
    key: event.replace('.', '_'),
    name: event === 'call.answered' ? 'Call Answered' : 'Call Ended'
  })
    .triggerGroup(callEvents)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['callId', 'direction', 'numberId'])
    .matches(payload => eventSchema.safeParse(payload).data?.event === event)
    .map(async ctx => ({ type: event, id: eventId(ctx.input), output: ctx.input }))
    .build()
);
