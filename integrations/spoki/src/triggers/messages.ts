import { Buffer } from 'node:buffer';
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

const types = ['message.inbound', 'message.outbound'] as const;
const eventType = z.enum(types);
const numericId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const secretSchema = z.string().regex(/^whsec_\S+$/);
const target = z.object({ accountId: numericId });
const account = z.object({ id: numericId, name: z.string().min(1) });
const hookIdentity = z.object({ id: numericId });
const listedHook = hookIdentity
  .extend({ url: z.string(), event: z.string(), account: numericId })
  .passthrough();
const hook = hookIdentity.extend({
  version: z.literal(2),
  url: z.string(),
  event: eventType,
  account: numericId,
  is_active: z.literal(true),
  secret: secretSchema
});
const registration = target.extend({
  hooks: z.object({
    'message.inbound': z.object({ id: numericId, secret: secretSchema }),
    'message.outbound': z.object({ id: numericId, secret: secretSchema })
  })
});
const providerEvent = z.object({ version: z.literal(2), event: z.string() });
const eventSchema = providerEvent.extend({
  event: eventType,
  event_uuid: z.string().min(1),
  timestamp: z.number(),
  data: z
    .object({
      uuid: z.string().min(1),
      chat_uuid: z.string().min(1),
      content_type: z.string().nullish(),
      send_status: z.string().nullish()
    })
    .passthrough()
});
const outputSchema = z.object({
  accountId: numericId,
  messageId: z.string(),
  chatId: z.string(),
  timestamp: z.number(),
  message: eventSchema.shape.data
});
const payloadSchema = eventSchema.extend({ accountId: numericId });

async function getAccount(client: Client) {
  const accounts = parseWithServiceError(
    z.array(account),
    await client.listAccounts(),
    'Spoki returned an invalid account list.'
  );
  const unique = [...new Map(accounts.map(value => [value.id, value])).values()];
  if (unique.length > 1)
    throw createApiServiceError(
      'Use an API key belonging to one Spoki account for message events.'
    );
  return unique[0];
}

async function deleteHook(client: Client, id: number) {
  try {
    await client.deleteExternalWebhook(id);
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;
    const hooks = parseWithServiceError(
      z.array(hookIdentity),
      await client.listExternalWebhooks(),
      'Spoki did not confirm the webhook was removed.'
    );
    if (hooks.some(hook => hook.id === id)) throw error;
  }
}

async function listHooks(client: Client) {
  return parseWithServiceError(
    z.array(listedHook),
    await client.listExternalWebhooks(),
    'Spoki returned an invalid webhook list.'
  );
}

function findHook(
  hooks: z.infer<typeof listedHook>[],
  accountId: number,
  url: string,
  event: (typeof types)[number]
) {
  const exact = hooks.filter(
    hook => hook.account === accountId && hook.url === url && hook.event === event
  );
  if (exact.length > 1)
    throw createApiServiceError(
      'Spoki returned multiple webhooks for the same event destination.'
    );
  if (!exact.length) return undefined;
  return parseWithServiceError(
    hook,
    exact[0],
    'The existing Spoki webhook is not an active V2 webhook with a signing secret.'
  );
}

const targetId = (accountId: number) => String(accountId);
const eventId = (value: z.infer<typeof payloadSchema>) =>
  JSON.stringify([value.accountId, value.event, value.event_uuid]);

export const messageEvents = triggerGroup(spec, {
  key: 'message_events',
  name: 'Message Events',
  eventSchema: payloadSchema
})
  .webhook({
    autoRegistration: {
      async webhookTargetList(ctx) {
        if (ctx.input.pageToken !== null)
          throw createApiServiceError('Spoki account discovery does not use a page token.');
        let current: Awaited<ReturnType<typeof getAccount>>;
        try {
          current = await getAccount(new Client(ctx.auth));
        } catch (error) {
          if ([403, 404].includes(getUpstreamErrorStatus(error) ?? 0))
            return { targets: [], nextPageToken: null, isPartial: true };
          throw error;
        }
        return {
          targets: current
            ? [
                {
                  webhookTargetIdentifier: targetId(current.id),
                  webhookTargetPayload: { accountId: current.id },
                  targetOwnership: 'multi_user',
                  name: current.name,
                  metadata: { accountId: current.id }
                }
              ]
            : [],
          nextPageToken: null
        };
      },
      async webhookRegister(ctx) {
        const { accountId } = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Spoki account target.'
        );
        const client = new Client(ctx.auth);
        if (
          ctx.input.webhookTargetIdentifier !== targetId(accountId) ||
          (await getAccount(client))?.id !== accountId
        )
          throw createApiServiceError(
            'The connected Spoki account no longer matches the target.'
          );
        const url = z.string().url().max(2000).safeParse(ctx.input.webhookUrl);
        if (!url.success || new URL(url.data).protocol !== 'https:')
          throw createApiServiceError('Spoki requires an HTTPS webhook URL.');

        const existing = await listHooks(client);
        const existingIds = new Set(existing.map(hook => hook.id));
        const createdIds = new Set<number>();
        const recover = async (event: (typeof types)[number], originalError: unknown) => {
          try {
            const recovered = findHook(await listHooks(client), accountId, url.data, event);
            if (recovered && !existingIds.has(recovered.id)) {
              createdIds.add(recovered.id);
              return { id: recovered.id, secret: recovered.secret };
            }
          } catch {
            ctx.warn('spoki_webhook_registration_readback_failed');
          }
          throw originalError;
        };
        const create = async (event: (typeof types)[number]) => {
          const previous = findHook(existing, accountId, url.data, event);
          if (previous) return { id: previous.id, secret: previous.secret };

          let response: unknown;
          try {
            response = await client.createExternalWebhook(event, url.data);
          } catch (error) {
            return recover(event, error);
          }
          const identity = hookIdentity.safeParse(response);
          if (!identity.success)
            return recover(
              event,
              createApiServiceError('Spoki did not return the created webhook ID.')
            );
          if (existingIds.has(identity.data.id))
            throw createApiServiceError('Spoki returned the ID of an existing webhook.');
          createdIds.add(identity.data.id);
          const created = hook.safeParse(response);
          if (
            !created.success ||
            created.data.account !== accountId ||
            created.data.event !== event ||
            created.data.url !== url.data
          )
            throw createApiServiceError('Spoki returned a webhook with unexpected settings.');
          return { id: created.data.id, secret: created.data.secret };
        };
        try {
          const inbound = await create('message.inbound');
          const outbound = await create('message.outbound');
          if (inbound.id === outbound.id || inbound.secret === outbound.secret)
            throw createApiServiceError('Spoki did not return separate message webhooks.');
          return {
            webhookRegistrationIdentifier: JSON.stringify([inbound.id, outbound.id]),
            webhookRegistrationPayload: {
              accountId,
              hooks: { 'message.inbound': inbound, 'message.outbound': outbound }
            }
          };
        } catch (error) {
          for (const id of createdIds) {
            try {
              await deleteHook(client, id);
            } catch {
              ctx.warn('spoki_webhook_registration_cleanup_failed');
            }
          }
          throw error;
        }
      },
      async webhookUnregister(ctx) {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Spoki webhook registration.'
        );
        const client = new Client(ctx.auth);
        if ((await getAccount(client))?.id !== saved.accountId)
          throw createApiServiceError(
            'The connected Spoki account does not own these webhooks.'
          );
        for (const entry of Object.values(saved.hooks)) await deleteHook(client, entry.id);
      }
    },
    async process(ctx) {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `spoki_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const signature = /^t=(\d+),v2=([a-f0-9]{64})$/.exec(
        request.headers.get('x-spoki-signature') ?? ''
      );
      if (!signature) return skip('signature_invalid', 401);
      if (Math.abs(Math.floor(Date.now() / 1000) - Number(signature[1])) > 300)
        return skip('signature_stale', 401);
      const raw = Buffer.from(await request.arrayBuffer());
      const signed = Buffer.concat([Buffer.from(`${signature[1]}.`), raw]);
      const signedType = types.find(event =>
        verifyHmacSignature({
          payload: signed,
          secret: saved.data.hooks[event].secret,
          signature: signature[2]!,
          digest: 'hex'
        })
      );
      if (!signedType) return skip('signature_invalid', 401);
      // The account header is undocumented; the per-hook secret already identifies the account.
      const sender = request.headers.get('x-spoki-account');
      if (sender !== null && sender !== targetId(saved.data.accountId))
        return skip('account_mismatch', 403);
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('json_invalid', 400);
      }
      const envelope = providerEvent.safeParse(body);
      if (!envelope.success) return skip('envelope_invalid', 400);
      if (!eventType.safeParse(envelope.data.event).success)
        return skip('event_unsupported', 200);
      if (envelope.data.event !== signedType) return skip('event_mismatch', 403);
      const parsed = eventSchema.safeParse(body);
      if (!parsed.success) return skip('event_invalid', 400);
      const payload = { ...parsed.data, accountId: saved.data.accountId };
      return {
        events: [{ payload, idempotencyKey: eventId(payload), matchers: [] }],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => []) // Automatic subscriptions route by account target.
  .build();

export const messageTriggers = types.map(event =>
  SlateTrigger.create(spec, {
    key: event === 'message.inbound' ? 'message_received' : 'message_sent',
    name: event === 'message.inbound' ? 'Message Received' : 'Message Sent',
    description:
      event === 'message.inbound'
        ? 'An inbound message was received or updated.'
        : 'An outbound message was sent or updated.'
  })
    .triggerGroup(messageEvents)
    .input(payloadSchema)
    .output(outputSchema)
    .eventAttributes(['accountId', 'messageId', 'chatId'])
    .matches(payload => {
      const parsed = payloadSchema.safeParse(payload);
      return parsed.success && parsed.data.event === event;
    })
    .map(async ({ input }) => ({
      type: input.event,
      id: eventId(input),
      output: {
        accountId: input.accountId,
        messageId: input.data.uuid,
        chatId: input.data.chat_uuid,
        timestamp: input.timestamp,
        message: input.data
      }
    }))
    .build()
);
