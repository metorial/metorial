import { randomUUID } from 'node:crypto';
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
import { Client } from '../lib/client';
import { spec } from '../spec';

const eventName = 'card.sent';
const accountId = z.number().int().positive();
const hookId = z.uuid();
const signingSecret = z.string().regex(/^[0-9a-f]{64}$/i);
const timestamp = z.iso.datetime({ offset: true });
const target = z.object({ accountId, mode: z.literal('live') });
const registration = target.extend({ hookId, signingSecret });
const identity = z.object({
  mode: z.enum(['live', 'sandbox']),
  account: z.object({ id: accountId, name: z.string().min(1) })
});
const hookIdentity = z.object({
  id: hookId,
  account_id: accountId
});
const listedHook = hookIdentity.extend({
  url: z.string(),
  description: z.string().nullish()
});
const createdHook = hookIdentity.extend({
  url: z.string(),
  events: z.tuple([z.literal(eventName)]),
  active: z.literal(true),
  signing_secret_set: z.literal(true),
  signing_secret: signingSecret
});
const print = z.object({
  id: z.uuid(),
  contact_id: z.number().int().nullish(),
  external_id: z.string().nullish(),
  status: z.enum(['sent', 'printed', 'canceled']),
  print_at: z.iso.date().optional(),
  printed_at: timestamp.nullish(),
  target_country_code: z.string().optional()
});
const card = z.object({
  id: z.uuid(),
  account_id: accountId,
  type: z.enum(['CardSingle', 'CardMulti']),
  status: z.literal('sent'),
  motive_id: z.number().int().optional(),
  contacts_count: z.number().int().nonnegative().optional(),
  deliver_at: z.iso.date().optional(),
  test_mode: z.boolean()
});
const event = z.object({
  event: z.literal(eventName),
  api_version: z.string().min(1),
  created_at: timestamp,
  data: z.object({ card, prints: z.array(print) })
});
const output = z.object({
  ...card.omit({ id: true, account_id: true, test_mode: true }).shape,
  cardId: z.uuid(),
  accountId,
  sentAt: timestamp,
  prints: z.array(print)
});

const targetId = (id: number) => `${id}:live`;
const current = async (client: Client) =>
  parseWithServiceError(
    identity,
    await client.get('/me'),
    'EchtPost returned invalid account metadata.'
  );
const hookPath = (id: string) => `/hooks/${id}`;

const listAccountHooks = async <T extends z.infer<typeof hookIdentity>>(
  client: Client,
  account: number,
  schema: z.ZodType<T>
) => {
  const page = await client.list('/hooks', { page: 1, per_page: 200 });
  const hooks = parseWithServiceError(
    z.array(schema),
    page.items,
    'EchtPost returned an invalid webhook list.'
  );
  const complete =
    hooks.length <= 10 &&
    (page.totalPages ?? 1) <= 1 &&
    !/\brel\s*=\s*"?next\b/i.test(page.links ?? '') &&
    (page.totalCount === undefined || page.totalCount === hooks.length) &&
    hooks.every(hook => hook.account_id === account) &&
    new Set(hooks.map(hook => hook.id)).size === hooks.length;
  return { hooks, complete };
};

const removeAccountHook = async (client: Client, account: number, id: string) => {
  try {
    await client.remove(hookPath(id));
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;
    // A complete authorized listing distinguishes absence from denied deletion.
    const { hooks, complete } = await listAccountHooks(client, account, hookIdentity);
    if (!complete || hooks.some(hook => hook.id === id)) throw error;
  }
};

const rollbackCreation = async (
  client: Client,
  account: number,
  url: string,
  description: string
) => {
  try {
    const { hooks, complete } = await listAccountHooks(client, account, listedHook);
    const matches = hooks.filter(hook => hook.url === url && hook.description === description);
    if (complete && matches.length <= 1) {
      const hook = matches[0];
      if (hook) await removeAccountHook(client, account, hook.id);
      return;
    }
  } catch (error) {
    throw createApiServiceError(
      'EchtPost could not confirm webhook cleanup after creation. Check the account’s webhook subscriptions before retrying.',
      { upstreamStatus: getUpstreamErrorStatus(error) }
    );
  }
  throw createApiServiceError(
    'EchtPost returned an ambiguous webhook list. No subscription was removed; check the account’s webhook subscriptions before retrying.'
  );
};

export const cardEvents = triggerGroup(spec, {
  key: 'card_events',
  name: 'Postcard Events',
  description: 'Receive notifications when live postcards are marked as sent.',
  eventSchema: event
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null) {
          throw createApiServiceError(
            'EchtPost account discovery does not accept a page token.'
          );
        }
        const account = await current(new Client(ctx.auth));
        if (account.mode === 'sandbox') return { targets: [], nextPageToken: null };
        return {
          targets: [
            {
              webhookTargetIdentifier: targetId(account.account.id),
              webhookTargetPayload: { accountId: account.account.id, mode: account.mode },
              targetOwnership: 'multi_user',
              name: account.account.name,
              metadata: { accountId: account.account.id, mode: account.mode }
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const selected = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid EchtPost webhook target.'
        );
        const client = new Client(ctx.auth);
        const account = await current(client);
        if (
          account.mode !== 'live' ||
          account.account.id !== selected.accountId ||
          ctx.input.webhookTargetIdentifier !== targetId(selected.accountId)
        ) {
          throw createApiServiceError(
            'The EchtPost live account no longer matches this target.'
          );
        }
        const url = parseWithServiceError(
          z
            .url({ protocol: /^https$/ })
            .max(2048)
            .refine(value => {
              const parsed = new URL(value);
              return !parsed.username && !parsed.password && !parsed.hash;
            }),
          ctx.input.webhookUrl,
          'Provide a public HTTPS webhook URL without credentials or a fragment.'
        );
        // Use the documented description as an attempt marker. A callback URL can already
        // belong to another subscription, and the signing secret cannot be read back.
        const description = `Postcard Sent (${randomUUID()})`;
        let response: Awaited<ReturnType<Client['request']>>;
        try {
          response = await client.request('POST', '/hooks', {
            url,
            events: [eventName],
            active: true,
            description
          });
        } catch (error) {
          const status = getUpstreamErrorStatus(error);
          if (status === undefined || status === 408 || status >= 500) {
            await rollbackCreation(client, selected.accountId, url, description);
          }
          throw error;
        }
        const hook = createdHook.safeParse(response.data);
        if (
          response.status !== 201 ||
          !hook.success ||
          hook.data.url !== url ||
          hook.data.account_id !== selected.accountId
        ) {
          await rollbackCreation(client, selected.accountId, url, description);
          throw createApiServiceError(
            'EchtPost did not confirm the requested webhook configuration.'
          );
        }
        return {
          webhookRegistrationIdentifier: hook.data.id,
          webhookRegistrationPayload: {
            ...selected,
            hookId: hook.data.id,
            signingSecret: hook.data.signing_secret
          }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid EchtPost webhook registration.'
        );
        const client = new Client(ctx.auth);
        const account = await current(client);
        if (account.mode !== saved.mode || account.account.id !== saved.accountId) {
          throw createApiServiceError(
            'Reconnect to the live EchtPost account that owns this webhook.'
          );
        }
        await removeAccountHook(client, saved.accountId, saved.hookId);
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (reason: string, status: number) => {
        const code = `echtpost_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, {
          status,
          body: '',
          ...(status === 405 ? { headers: { Allow: 'POST' } } : {})
        });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST') return reject('method_invalid', 405);
      const signature = request.headers.get('x-echtpost-signature-v2');
      if (!signature) return reject('signature_missing', 401);
      if (!/^sha256=[0-9a-f]{64}$/.test(signature)) return reject('signature_invalid', 401);
      const attemptAt = request.headers.get('x-echtpost-timestamp');
      if (!attemptAt || !timestamp.safeParse(attemptAt).success) {
        return reject('envelope_invalid', 400);
      }
      const raw = new Uint8Array(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: saved.data.signingSecret,
          payload: Buffer.concat([Buffer.from(`${attemptAt}.`), raw]),
          signature,
          prefix: 'sha256=',
          digest: 'hex'
        })
      )
        return reject('signature_invalid', 401);
      // Every retry carries a new signed timestamp, so only the attempt has to be recent.
      if (Math.abs(Date.now() - Date.parse(attemptAt)) > 5 * 60_000) {
        return reject('timestamp_stale', 401);
      }

      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return reject('json_invalid', 400);
      }
      const envelope = z.object({ event: z.string().min(1) }).safeParse(body);
      const delivery = hookId.safeParse(request.headers.get('x-echtpost-delivery'));
      if (!envelope.success || !delivery.success) {
        return reject('envelope_invalid', 400);
      }
      if (request.headers.get('x-echtpost-event') !== envelope.data.event) {
        return reject('event_header_mismatch', 400);
      }
      if (envelope.data.event !== eventName) return reject('event_unsupported', 200);
      const parsed = event.safeParse(body);
      if (!parsed.success) return reject('envelope_invalid', 400);
      if (
        parsed.data.data.card.account_id !== saved.data.accountId ||
        parsed.data.data.card.test_mode
      ) {
        return reject('target_mismatch', 403);
      }
      // The delivery ID is unsigned; the signed card ID is stable and has one event.
      return {
        events: [
          { payload: parsed.data, matchers: [], idempotencyKey: parsed.data.data.card.id }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  // Automatic delivery is routed through account target subscriptions.
  .routingMatchers(async () => [])
  .build();

export const cardSent = SlateTrigger.create(spec, { key: 'card_sent', name: 'Postcard Sent' })
  .triggerGroup(cardEvents)
  .input(event)
  .output(output)
  .eventAttributes(['cardId', 'accountId', 'type'])
  .matches(value => event.safeParse(value).success)
  .map(async ({ input }) => {
    const { id, account_id, test_mode: _testMode, ...fields } = input.data.card;
    return {
      type: eventName,
      id,
      output: {
        ...fields,
        cardId: id,
        accountId: account_id,
        sentAt: input.created_at,
        prints: input.data.prints
      }
    };
  })
  .build();
