import { randomBytes } from 'node:crypto';
import {
  assertNewPageToken,
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { DialpadClient, isMissing } from '../lib/client';
import { company } from '../lib/models';
import { spec } from '../spec';

const states = ['ringing', 'connected', 'missed', 'hangup'] as const;
const id = z.string().regex(/^[1-9]\d{0,18}$/);
const numericId = z
  .number()
  .int()
  .positive()
  .transform(value => String(value));
const wireId = z.union([id, numericId]);
const environment = z.enum(['production', 'sandbox']);
const target = z.object({ environment, companyId: id });
const receipt = z.object({ id: wireId });
const webhookReference = receipt.extend({
  hook_url: z.string().nullish(),
  signature: z.object({ secret: z.string().nullish() }).nullish()
});
const listedWebhook = webhookReference.extend({ hook_url: z.string().nullable() });
const callSubscription = receipt.extend({
  webhook: webhookReference.nullish(),
  call_states: z.array(z.string()).nullish(),
  enabled: z.boolean().nullish(),
  target_type: z.string().nullish(),
  target_id: wireId.nullish(),
  group_calls_only: z.boolean().nullish()
});
const listedCallSubscription = callSubscription
  .extend({ websocket: receipt.nullish() })
  .refine(row => (row.webhook != null) !== (row.websocket != null));
const isCompanySubscription = (value: z.infer<typeof callSubscription>) =>
  value.enabled === true &&
  value.target_type == null &&
  value.target_id == null &&
  value.group_calls_only !== true &&
  value.call_states?.length === states.length &&
  states.every(state => value.call_states?.includes(state));
const registration = target.extend({
  webhookId: id,
  subscriptionId: id,
  secret: z.string().regex(/^[a-f0-9]{64}$/)
});
const eventSchema = z
  .object({
    call_id: wireId,
    event_timestamp: z.number().int().positive(),
    state: z.enum(states),
    direction: z.enum(['inbound', 'outbound']).nullish(),
    entry_point_call_id: wireId.nullish(),
    operator_call_id: wireId.nullish()
  })
  .passthrough();
const skip = (reason: string, status: number, headers?: Record<string, string>) =>
  skipWebhook(`dialpad_webhook_${reason}`, { status, headers });
const fail = (message: string) =>
  createApiServiceError(message, { reason: 'dialpad_webhook_setup' });
const targetKey = (value: z.infer<typeof target>) => `${value.environment}:${value.companyId}`;
const getCompany = async (client: DialpadClient, env: string) => {
  const resolved = company(await client.getCompany());
  return {
    ...parseWithServiceError(
      target,
      { environment: env, companyId: resolved.companyId },
      'Invalid Dialpad company identity.'
    ),
    name: resolved.name ?? 'Dialpad company'
  };
};
type Kind = 'webhooks' | 'subscriptions/call';
async function inventory<T extends { id: string }>(
  client: DialpadClient,
  kind: Kind,
  item: z.ZodType<T>
) {
  const schema = z.object({
    items: z.array(item).nullable(),
    cursor: z
      .string()
      .regex(/^[!-~]{1,2048}$/)
      .nullish()
  });
  const cursors = new Set<string>();
  const rows = new Map<string, T>();
  let cursor: string | undefined;
  for (let n = 0; n < 20; n++) {
    const page = parseWithServiceError(
      schema,
      await client.callWebhookList(kind, cursor),
      'Dialpad returned an invalid webhook inventory page.'
    );
    for (const row of page.items ?? []) {
      if (rows.has(row.id))
        throw fail('Dialpad repeated an identity in its webhook inventory.');
      rows.set(row.id, row);
    }
    if (page.cursor == null) return [...rows.values()];
    assertNewPageToken(cursors, page.cursor, () =>
      fail('Dialpad repeated its webhook inventory cursor.')
    );
    cursor = page.cursor;
  }
  throw fail('Dialpad webhook inventory exceeded the cleanup page limit.');
}

const remove = async (client: DialpadClient, kind: Kind, id: string) => {
  try {
    await client.deleteCallWebhook(kind, id);
  } catch (error) {
    if (!isMissing(error)) throw error;
    if ((await inventory(client, kind, receipt)).some(item => item.id === id)) throw error;
  }
};

async function reconcileCreate(
  client: DialpadClient,
  expected: z.infer<typeof target>,
  url: string,
  secret: string,
  confirmedWebhookId: string | undefined
) {
  if (targetKey(expected) !== targetKey(await getCompany(client, expected.environment)))
    throw fail('The connected Dialpad company changed during webhook registration.');

  const hooks = await inventory(client, 'webhooks', listedWebhook);
  const [hook, ...others] = hooks.filter(row => row.hook_url === url);
  if (!hook && !confirmedWebhookId) return;
  if (
    !hook ||
    others.length ||
    (confirmedWebhookId && confirmedWebhookId !== hook.id) ||
    (hook.signature?.secret != null && hook.signature.secret !== secret)
  )
    throw fail('Dialpad did not confirm a unique matching webhook for cleanup.');

  // The list response associates a subscription via webhook.id, not endpoint_id.
  const subscriptions = await inventory(client, 'subscriptions/call', listedCallSubscription);
  const [match, ...otherSubscriptions] = subscriptions.filter(
    row => row.webhook?.id === hook.id
  );
  if (match) {
    const linked = match.webhook;
    if (
      !confirmedWebhookId ||
      otherSubscriptions.length ||
      !isCompanySubscription(match) ||
      (linked?.hook_url != null && linked.hook_url !== url) ||
      (linked?.signature?.secret != null && linked.signature.secret !== secret)
    )
      throw fail('Dialpad did not confirm a unique matching call subscription for cleanup.');
    await remove(client, 'subscriptions/call', match.id);
  }
  await remove(client, 'webhooks', hook.id);
}

export const callEvents = triggerGroup(spec, {
  key: 'calls',
  name: 'Call Events',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw fail('Dialpad company discovery is not paginated.');
        let resolved: Awaited<ReturnType<typeof getCompany>>;
        try {
          resolved = await getCompany(new DialpadClient(ctx.auth), ctx.auth.environment);
        } catch (error) {
          if (getUpstreamErrorStatus(error) === 403 || getUpstreamErrorStatus(error) === 404)
            return { targets: [], nextPageToken: null, isPartial: true };
          throw error;
        }
        return {
          targets: [
            {
              name: resolved.name,
              metadata: {},
              webhookTargetIdentifier: targetKey(resolved),
              webhookTargetPayload: {
                environment: resolved.environment,
                companyId: resolved.companyId
              },
              targetOwnership: 'multi_user' as const
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const expected = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Dialpad company target.'
        );
        const client = new DialpadClient(ctx.auth);
        if (
          targetKey(expected) !== ctx.input.webhookTargetIdentifier ||
          targetKey(expected) !== targetKey(await getCompany(client, ctx.auth.environment))
        )
          throw fail(
            'The connected Dialpad company or environment does not match the target.'
          );
        const webhookUrl = parseWithServiceError(
          z.url({ protocol: /^https$/ }).refine(url => {
            const parsed = new URL(url);
            return !parsed.username && !parsed.password && !parsed.hash;
          }),
          ctx.input.webhookUrl,
          'Use an HTTPS callback URL.'
        );
        const secret = randomBytes(32).toString('hex');
        let webhookId: string | undefined;
        let subscriptionId: string | undefined;
        let subscriptionStarted = false;
        try {
          const webhook = await client.createCallWebhook(webhookUrl, secret);
          webhookId = parseWithServiceError(
            receipt,
            webhook,
            'Dialpad did not return a webhook ID.'
          ).id;
          if (
            !z.object({ hook_url: z.literal(webhookUrl) }).safeParse(webhook).success ||
            !Number.isSafeInteger(Number(webhookId))
          )
            throw fail('Dialpad did not confirm the requested webhook.');
          subscriptionStarted = true;
          const subscription = await client.createCallSubscription(Number(webhookId), states);
          const actual = parseWithServiceError(
            callSubscription,
            subscription,
            'Dialpad did not return a valid call subscription.'
          );
          if (actual.webhook?.id !== webhookId)
            throw fail('Dialpad did not confirm the call subscription webhook.');
          subscriptionId = actual.id;
          if (
            !isCompanySubscription(actual) ||
            (actual.webhook.hook_url != null && actual.webhook.hook_url !== webhookUrl) ||
            (actual.webhook.signature?.secret != null &&
              actual.webhook.signature.secret !== secret)
          )
            throw fail('Dialpad did not confirm the requested company call subscription.');
        } catch (error) {
          const status = getUpstreamErrorStatus(error);
          if (
            !subscriptionId &&
            (status === undefined || status >= 500 || (status >= 200 && status < 300)) &&
            (webhookId === undefined || subscriptionStarted)
          ) {
            try {
              await reconcileCreate(client, expected, webhookUrl, secret, webhookId);
            } catch {
              throw fail(
                'Dialpad registration was not confirmed, and cleanup could not safely verify removal. Check the company webhook and call subscription inventories before retrying.'
              );
            }
            throw error;
          }
          if (subscriptionId) await remove(client, 'subscriptions/call', subscriptionId);
          if (webhookId) await remove(client, 'webhooks', webhookId);
          throw error;
        }
        return {
          webhookRegistrationIdentifier: subscriptionId,
          webhookRegistrationPayload: { ...expected, webhookId, subscriptionId, secret }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Dialpad callback.'
        );
        const client = new DialpadClient(ctx.auth);
        if (targetKey(saved) !== targetKey(await getCompany(client, ctx.auth.environment)))
          throw fail(
            'The connected Dialpad company or environment differs from the saved callback.'
          );
        await remove(client, 'subscriptions/call', saved.subscriptionId);
        await remove(client, 'webhooks', saved.webhookId);
      }
    },
    process: async ctx => {
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const decode = (bytes: Uint8Array) =>
        new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      let raw: string;
      try {
        raw = decode(new Uint8Array(await request.arrayBuffer()));
      } catch {
        return skip('utf8_invalid', 400);
      }
      const token = /^([\w-]+)\.([\w-]+)\.([\w-]{43})$/.exec(raw);
      if (
        !token ||
        !verifyHmacSignature({
          secret: saved.data.secret,
          payload: `${token[1]}.${token[2]}`,
          signature: Buffer.from(token[3]!, 'base64url').toString('base64'),
          digest: 'base64'
        })
      )
        return skip('signature_invalid', 401);
      let payload: unknown;
      try {
        const header = JSON.parse(decode(Buffer.from(token[1]!, 'base64url'))) as unknown;
        if (!z.object({ alg: z.literal('HS256') }).safeParse(header).success)
          return skip('signature_invalid', 401);
        payload = JSON.parse(decode(Buffer.from(token[2]!, 'base64url')));
      } catch {
        return skip('json_invalid', 400);
      }
      const envelope = z.object({ state: z.string().min(1) }).safeParse(payload);
      if (!envelope.success) return skip('envelope_invalid', 400);
      if (!eventSchema.shape.state.safeParse(envelope.data.state).success)
        return skip('event_unsupported', 200);
      const parsed = eventSchema.safeParse(payload);
      if (!parsed.success) return skip('event_invalid', 400);
      // Dialpad does not include company or hook identity in the documented call event.
      // The secret is unique to this hook; the target subscription routes the verified event.
      // This link opens the call review without a login, so it is not passed on.
      const { public_call_review_share_link: _, ...call } = parsed.data;
      return {
        response: { status: 200 },
        events: [{ payload: call, matchers: [], idempotencyKey: eventId(parsed.data) }]
      };
    }
  })
  .routingMatchers(async () => [])
  .build();

const eventId = (event: z.infer<typeof eventSchema>) =>
  `${event.call_id}:${event.state}:${event.event_timestamp}`;
const output = z.object({
  callId: z.string(),
  state: z.enum(states),
  eventTimestamp: z.number(),
  direction: z.string().nullish(),
  entryPointCallId: z.string().nullish(),
  operatorCallId: z.string().nullish(),
  payload: eventSchema
});
const callTrigger = (state: (typeof states)[number], key: string, name: string) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(callEvents)
    .input(eventSchema)
    .output(output)
    .eventAttributes(['callId', 'state', 'direction'])
    .matches(payload => eventSchema.safeParse(payload).data?.state === state)
    .map(async ({ input }) => ({
      type: `call.${state}`,
      id: eventId(input),
      output: {
        callId: input.call_id,
        state,
        eventTimestamp: input.event_timestamp,
        direction: input.direction,
        entryPointCallId: input.entry_point_call_id,
        operatorCallId: input.operator_call_id,
        payload: input
      }
    }))
    .build();

export const triggers = [
  callTrigger('ringing', 'call_ringing', 'Call Ringing'),
  callTrigger('connected', 'call_connected', 'Call Connected'),
  callTrigger('missed', 'call_missed', 'Call Missed'),
  callTrigger('hangup', 'call_ended', 'Call Ended')
];
