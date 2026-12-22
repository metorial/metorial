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
import { TwoChatClient } from '../lib/client';
import { signingSecret } from '../lib/webhook-secret';
import { spec } from '../spec';

const type = 'call.incoming.completed';
const groupKey = 'incoming_calls';
const accountId = z.string().regex(/^ACC[A-Za-z0-9-]+$/);
const channelId = z.string().regex(/^DID[A-Za-z0-9-]+$/);
const hookId = z.string().regex(/^WHK[A-Za-z0-9-]+$/);
const target = z.object({ accountId, channelId });
const registration = target.extend({ hookId, signingSecret });
const hookIdentity = z.object({ uuid: hookId });
const listedHook = hookIdentity.extend({
  event_name: z.string(),
  channel_uuid: z.string(),
  hook_url: z.string()
});
const createdHook = listedHook.extend({
  event_name: z.literal(type),
  channel_uuid: channelId
});
const numberPage = z.object({
  success: z.literal(true),
  count: z.number().int().nonnegative(),
  page: z.number().int().nonnegative(),
  numbers: z.array(
    z.object({
      uuid: channelId,
      account_uuid: accountId,
      phone_number: z.string().min(1),
      friendly_name: z.string().nullish(),
      status_text: z.string()
    })
  )
});
const payload = z
  .object({
    uuid: z.string().min(1),
    account_uuid: accountId,
    received_on_number_uuid: channelId,
    direction: z.literal('I'),
    active: z.literal(false),
    status: z.string().min(1),
    from: z.string().min(1),
    received_on_number: z.string().min(1)
  })
  .passthrough();
const output = z.object({
  callId: z.string(),
  channelId,
  caller: z.string(),
  number: z.string(),
  status: z.string(),
  call: payload
});
const eventSchema = z.object({ deliveryId: z.string().min(1), call: payload });
const targetId = (value: z.infer<typeof target>) =>
  JSON.stringify([value.accountId, value.channelId]);
const pageSize = 50;
const pageLimit = 10;
type CallTarget = {
  webhookTargetIdentifier: string;
  webhookTargetPayload: z.infer<typeof target>;
  targetOwnership: 'single_user';
  name: string;
  metadata: { phoneNumber: string };
};

async function assertAccount(client: TwoChatClient, expected: string) {
  const current = parseWithServiceError(
    z.object({ account: z.object({ uuid: accountId }) }),
    await client.getAccountInfo(),
    '2Chat returned an invalid account identity.'
  );
  if (current.account.uuid !== expected)
    throw createApiServiceError('The connected 2Chat account does not own this number.');
}

async function deleteHook(client: TwoChatClient, id: string) {
  try {
    parseWithServiceError(
      z.object({ success: z.literal(true) }),
      await client.deleteCallWebhook(id),
      '2Chat did not confirm webhook deletion.'
    );
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;
    const remaining = parseWithServiceError(
      z.object({ success: z.literal(true), webhooks: z.array(hookIdentity) }),
      await client.listCallWebhooks(),
      '2Chat did not confirm the webhook was removed.'
    );
    if (remaining.webhooks.some(hook => hook.uuid === id)) throw error;
  }
}

async function listHooks(client: TwoChatClient) {
  const result = parseWithServiceError(
    z.object({ success: z.literal(true), webhooks: z.array(listedHook) }),
    await client.listCallWebhooks(),
    '2Chat returned an invalid webhook list.'
  );
  return result.webhooks;
}

function findHook(hooks: z.infer<typeof listedHook>[], channelId: string, url: string) {
  const exact = hooks.filter(
    hook =>
      hook.channel_uuid === channelId && hook.hook_url === url && hook.event_name === type
  );
  if (exact.length > 1)
    throw createApiServiceError(
      '2Chat returned multiple webhooks for the same call destination.'
    );
  return exact[0];
}

export const incomingCalls = triggerGroup(spec, {
  key: groupKey,
  name: 'Incoming Calls',
  eventSchema
})
  .webhook({
    autoRegistration: {
      async webhookTargetList(ctx) {
        const page =
          parseWithServiceError(
            z
              .number()
              .int()
              .min(0)
              .max(pageLimit - 1)
              .nullable(),
            ctx.input.pageToken,
            'Invalid 2Chat virtual number page.'
          ) ?? 0;
        if (!ctx.auth.webhookSigningSecret)
          throw createApiServiceError(
            'Ask a 2Chat account admin for the webhook signing secret and add it to your connection.'
          );
        const client = new TwoChatClient(ctx.auth);
        let result: z.infer<typeof numberPage>;
        try {
          result = parseWithServiceError(
            numberPage,
            await client.listVirtualNumbers(page),
            '2Chat returned an invalid virtual number list.'
          );
        } catch (error) {
          if ([403, 404].includes(getUpstreamErrorStatus(error) ?? 0))
            return { targets: [], nextPageToken: null, isPartial: true };
          throw error;
        }
        if (result.page !== page || result.numbers.length > pageSize)
          throw createApiServiceError(
            '2Chat did not return the requested virtual number page.'
          );
        const targets = new Map<string, CallTarget>();
        for (const number of result.numbers) {
          if (number.status_text !== 'ACTIVE') continue;
          const value = { accountId: number.account_uuid, channelId: number.uuid };
          const key = targetId(value);
          targets.set(key, {
            webhookTargetIdentifier: key,
            webhookTargetPayload: value,
            targetOwnership: 'single_user',
            name: number.friendly_name || number.phone_number,
            metadata: { phoneNumber: number.phone_number }
          });
        }
        const more =
          result.numbers.length === pageSize || result.count > (page + 1) * pageSize;
        const isPartial = more && page + 1 === pageLimit;
        if (isPartial) ctx.warn('2chat_webhook_number_discovery_limit');
        return {
          targets: [...targets.values()],
          nextPageToken: more && !isPartial ? page + 1 : null,
          ...(isPartial ? { isPartial } : {})
        };
      },
      async webhookRegister(ctx) {
        const value = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid 2Chat virtual number target.'
        );
        const secret = parseWithServiceError(
          signingSecret,
          ctx.auth.webhookSigningSecret,
          'Add your 2Chat account webhook signing secret to the connection.'
        );
        const url = z.string().url().safeParse(ctx.input.webhookUrl);
        if (!url.success || new URL(url.data).protocol !== 'https:')
          throw createApiServiceError('Use an HTTPS destination for 2Chat webhooks.');
        if (targetId(value) !== ctx.input.webhookTargetIdentifier)
          throw createApiServiceError(
            'The supplied 2Chat number does not match the saved target.'
          );
        const client = new TwoChatClient(ctx.auth);
        await assertAccount(client, value.accountId);
        const existing = await listHooks(client);
        const savedHook = (hookId: string) => ({
          webhookRegistrationIdentifier: hookId,
          webhookRegistrationPayload: { ...value, hookId, signingSecret: secret }
        });
        const previous = findHook(existing, value.channelId, url.data);
        if (previous) return savedHook(previous.uuid);

        const existingIds = new Set(existing.map(hook => hook.uuid));
        const recover = async (originalError: unknown) => {
          try {
            // The account-scoped list does not include an account ID on rows.
            await assertAccount(client, value.accountId);
            const recovered = findHook(await listHooks(client), value.channelId, url.data);
            if (recovered && !existingIds.has(recovered.uuid))
              return savedHook(recovered.uuid);
          } catch {
            ctx.warn('2chat_webhook_registration_readback_failed');
          }
          throw originalError;
        };
        let response: unknown;
        try {
          response = await client.createIncomingCallWebhook(value.channelId, url.data);
        } catch (error) {
          return recover(error);
        }
        const verified = z
          .object({ success: z.literal(true), data: createdHook })
          .safeParse(response);
        if (
          !verified.success ||
          verified.data.data.channel_uuid !== value.channelId ||
          verified.data.data.hook_url !== url.data
        ) {
          const identity = z.object({ data: hookIdentity }).safeParse(response);
          if (!identity.success)
            return recover(
              createApiServiceError('2Chat did not return the created webhook ID.')
            );
          if (!existingIds.has(identity.data.data.uuid)) {
            try {
              await deleteHook(client, identity.data.data.uuid);
            } catch {
              ctx.warn('2chat_webhook_registration_cleanup_failed');
            }
          }
          throw createApiServiceError('2Chat returned a webhook with unexpected settings.');
        }
        if (existingIds.has(verified.data.data.uuid))
          throw createApiServiceError('2Chat returned the ID of an existing webhook.');
        return savedHook(verified.data.data.uuid);
      },
      async webhookUnregister(ctx) {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved 2Chat webhook registration.'
        );
        const client = new TwoChatClient(ctx.auth);
        await assertAccount(client, saved.accountId);
        await deleteHook(client, saved.hookId);
      }
    },
    async process(ctx) {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `2chat_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const id = request.headers.get('webhook-id') ?? '';
      const timestamp = request.headers.get('webhook-timestamp') ?? '';
      const signatures = (request.headers.get('webhook-signature') ?? '').split(/\s+/);
      if (!/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/.test(id) || !/^\d+$/.test(timestamp))
        return skip('signature_invalid', 401);
      if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300)
        return skip('signature_stale', 401);
      const raw = Buffer.from(await request.arrayBuffer());
      const signed = Buffer.concat([Buffer.from(`${id}.${timestamp}.`), raw]);
      const key = Buffer.from(saved.data.signingSecret.slice(6), 'base64');
      if (
        !signatures.some(
          signature =>
            /^v1,[A-Za-z0-9+/]{43}=$/.test(signature) &&
            verifyHmacSignature({
              secret: key,
              payload: signed,
              signature,
              prefix: 'v1,',
              digest: 'base64'
            })
        )
      )
        return skip('signature_invalid', 401);
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('json_invalid', 400);
      }
      const envelope = z
        .object({ direction: z.string(), active: z.boolean() })
        .safeParse(body);
      if (!envelope.success) return skip('envelope_invalid', 400);
      if (envelope.data.direction !== 'I' || envelope.data.active)
        return skip('event_unsupported', 200);
      const call = payload.safeParse(body);
      if (!call.success) return skip('event_invalid', 400);
      if (
        call.data.account_uuid !== saved.data.accountId ||
        call.data.received_on_number_uuid !== saved.data.channelId
      )
        return skip('target_mismatch', 403);
      return {
        events: [
          { payload: { deliveryId: id, call: call.data }, matchers: [], idempotencyKey: id }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => []) // Automatic subscriptions route by the registered number.
  .build();

export const incomingCallCompleted = SlateTrigger.create(spec, {
  key: 'incoming_call_completed',
  name: 'Incoming Call Completed',
  description: 'An incoming call on a 2Chat virtual number ended, including missed calls.'
})
  .triggerGroup(incomingCalls)
  .input(eventSchema)
  .output(output)
  .eventAttributes(['callId', 'channelId', 'status'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ({ input: { deliveryId, call } }) => ({
    type,
    id: deliveryId,
    output: {
      callId: call.uuid,
      channelId: call.received_on_number_uuid,
      caller: call.from,
      number: call.received_on_number,
      status: call.status,
      call
    }
  }))
  .build();
