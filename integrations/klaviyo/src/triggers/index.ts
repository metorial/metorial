import { randomBytes } from 'node:crypto';
import {
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { KlaviyoClient } from '../lib/client';
import { klaviyoServiceError } from '../lib/errors';
import { spec } from '../spec';

const topic = 'event:klaviyo.sent_sms';
const identifier = z.string().regex(/^[A-Za-z0-9_-]+$/);
const target = z.object({
  accountId: identifier,
  oauthClientId: z.string().min(1).optional()
});
const registration = target.extend({
  hookId: identifier,
  secret: z.string().regex(/^[a-f0-9]{64}$/)
});
const output = z.object({
  accountId: identifier,
  eventId: identifier,
  occurredAt: z.iso.datetime().nullable(),
  profileId: identifier.nullable(),
  metricId: identifier.nullable(),
  properties: z.record(z.string(), z.unknown())
});
const envelope = z.object({
  data: z
    .array(z.object({ external_id: identifier, topic: z.string(), payload: z.unknown() }))
    .max(1000),
  meta: z.object({
    klaviyo_account_id: identifier,
    klaviyo_webhook_id: identifier,
    timestamp: z.string()
  })
});
const resource = z.object({
  data: z.object({
    type: z.literal('event'),
    id: identifier,
    attributes: z.object({
      datetime: z.string().nullish(),
      event_properties: z.record(z.string(), z.unknown()).nullish()
    }),
    relationships: z
      .object({
        profile: z
          .object({ data: z.object({ type: z.literal('profile'), id: identifier }).nullish() })
          .optional(),
        metric: z
          .object({ data: z.object({ type: z.literal('metric'), id: identifier }).nullish() })
          .optional()
      })
      .optional()
  })
});
const hookIdentity = z.object({ type: z.literal('webhook'), id: identifier });
const created = z.object({
  data: hookIdentity.extend({
    attributes: z.object({
      name: z.string(),
      endpoint_url: z.url(),
      enabled: z.literal(true)
    }),
    relationships: z.object({
      'webhook-topics': z.object({
        data: z.tuple([z.object({ type: z.literal('webhook-topic'), id: z.literal(topic) })])
      })
    })
  })
});
const callbackUrl = z.url({ protocol: /^https$/ }).refine(value => {
  const url = new URL(value);
  return !url.username && !url.password && !url.hash;
});
const targetId = (value: z.infer<typeof target>) =>
  JSON.stringify([value.accountId, value.oauthClientId ?? null]);
type Credential = { token: string; authType?: string; oauthClientId?: string };
const clientFor = (auth: Credential, revision: string) =>
  new KlaviyoClient({ token: auth.token, isOAuth: auth.authType === 'oauth', revision });
const resolveTarget = async (client: KlaviyoClient, auth: Credential) => {
  if (auth.authType === 'oauth' && !auth.oauthClientId) {
    throw klaviyoServiceError(
      'Refresh or reconnect your Klaviyo OAuth connection to enable events.'
    );
  }
  const [account] = parseWithServiceError(
    z.tuple([
      z.object({
        type: z.literal('account'),
        id: identifier,
        attributes: z
          .object({
            contact_information: z
              .object({ organization_name: z.string().optional() })
              .optional()
          })
          .optional()
      })
    ]),
    (await client.getAccounts()).data,
    'Klaviyo did not return a single account identity.'
  );
  return {
    accountId: account.id,
    ...(auth.authType === 'oauth' ? { oauthClientId: auth.oauthClientId } : {}),
    name: account.attributes?.contact_information?.organization_name || 'Klaviyo account'
  };
};
const checkTopic = async (client: KlaviyoClient) => {
  parseWithServiceError(
    z.object({ data: z.object({ type: z.literal('webhook-topic'), id: z.literal(topic) }) }),
    await client.getWebhookTopic(topic),
    'Klaviyo did not confirm the inbound SMS topic.'
  );
};
const removeHook = async (client: KlaviyoClient, id: string) => {
  try {
    await client.deleteSystemWebhook(id);
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;
    const listing = parseWithServiceError(
      z.object({
        data: z.array(hookIdentity),
        links: z.object({ next: z.string().nullish() })
      }),
      await client.listSystemWebhooks(),
      'Klaviyo did not return an authoritative webhook list.'
    );
    if (listing.links.next || listing.data.some(hook => hook.id === id)) throw error;
  }
};

export const smsEvents = triggerGroup(spec, {
  key: 'sms_events',
  name: 'Klaviyo SMS Events',
  eventSchema: output
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken != null)
          throw klaviyoServiceError('Klaviyo account discovery does not support pagination.');
        try {
          const client = clientFor(ctx.auth, ctx.config.revision);
          const { name, ...selected } = await resolveTarget(client, ctx.auth);
          await checkTopic(client);
          return {
            targets: [
              {
                webhookTargetIdentifier: targetId(selected),
                webhookTargetPayload: selected,
                name,
                metadata: { accountId: selected.accountId },
                targetOwnership: 'single_user'
              }
            ],
            nextPageToken: null
          };
        } catch (error) {
          if (![403, 404].includes(getUpstreamErrorStatus(error) ?? 0)) throw error;
          return { targets: [], nextPageToken: null };
        }
      },
      webhookRegister: async ctx => {
        const client = clientFor(ctx.auth, ctx.config.revision);
        const selected = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Klaviyo webhook target.'
        );
        const current = await resolveTarget(client, ctx.auth);
        if (
          targetId(selected) !== targetId(current) ||
          ctx.input.webhookTargetIdentifier !== targetId(current)
        ) {
          throw klaviyoServiceError(
            'The Klaviyo credentials do not match the selected account and app.'
          );
        }
        await checkTopic(client);
        const url = parseWithServiceError(
          callbackUrl,
          ctx.input.webhookUrl,
          'Klaviyo events require an HTTPS callback URL.'
        );
        const secret = randomBytes(32).toString('hex');
        const name = 'Inbound SMS Events';
        const response = await client.createSystemWebhook({ name, url, secret, topic });
        const result = created.safeParse(response);
        // Klaviyo can truncate the URL in responses; verify the origin and returned prefix.
        if (
          !result.success ||
          result.data.data.attributes.name !== name ||
          new URL(result.data.data.attributes.endpoint_url).origin !== new URL(url).origin ||
          !(
            url.startsWith(result.data.data.attributes.endpoint_url) ||
            result.data.data.attributes.endpoint_url === `${url}/`
          )
        ) {
          const parsed = z.object({ data: hookIdentity }).safeParse(response);
          if (parsed.success) await removeHook(client, parsed.data.data.id);
          throw klaviyoServiceError(
            'Klaviyo did not confirm the requested webhook configuration.'
          );
        }
        const hookId = result.data.data.id;
        return {
          webhookRegistrationIdentifier: hookId,
          webhookRegistrationPayload: { ...selected, hookId, secret }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Klaviyo webhook.'
        );
        const client = clientFor(ctx.auth, ctx.config.revision);
        if (targetId(await resolveTarget(client, ctx.auth)) !== targetId(saved)) {
          throw klaviyoServiceError(
            'The Klaviyo credentials do not match the webhook account and app.'
          );
        }
        await removeHook(client, saved.hookId);
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `klaviyo_webhook_${reason}`;
        if (status === 200) ctx.info(code);
        else ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST') return reject('method_invalid', 405, { Allow: 'POST' });
      const signature = request.headers.get('Klaviyo-Signature');
      const timestamp = request.headers.get('Klaviyo-Timestamp');
      const timestampMs = Date.parse(timestamp ?? '');
      if (
        !timestamp ||
        new Date(timestampMs).toUTCString() !== timestamp ||
        !signature ||
        !/^[a-f0-9]{64}$/.test(signature)
      )
        return reject('authorization_invalid', 401);
      const age = Date.now() - timestampMs;
      if (age < -300_000 || age > 3600_000) return reject('timestamp_outside_window', 401);
      let raw: unknown;
      try {
        const body = Buffer.from(await request.arrayBuffer());
        if (
          !verifyHmacSignature({
            secret: saved.data.secret,
            signature,
            digest: 'hex',
            payload: Buffer.concat([body, Buffer.from(timestamp)])
          })
        ) {
          return reject('signature_invalid', 401);
        }
        raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
      } catch {
        return reject('json_invalid', 400);
      }
      const parsed = envelope.safeParse(raw);
      if (!parsed.success) return reject('envelope_invalid', 400);
      const { data, meta } = parsed.data;
      const { hookId, accountId } = saved.data;
      if (
        meta.klaviyo_webhook_id !== hookId ||
        request.headers.get('Klaviyo-Webhook-Id') !== hookId ||
        meta.klaviyo_account_id !== accountId ||
        Math.floor(Date.parse(meta.timestamp) / 1000) * 1000 !== timestampMs
      ) {
        return reject('target_mismatch', 403);
      }
      const events = new Map<
        string,
        { payload: z.infer<typeof output>; matchers: []; idempotencyKey: string }
      >();
      for (const item of data) {
        if (item.topic !== topic) continue;
        const event = resource.safeParse(item.payload);
        if (!event.success || event.data.data.id !== item.external_id)
          return reject('event_invalid', 400);
        const { attributes, relationships } = event.data.data;
        const occurredAt = Date.parse(attributes.datetime?.replace(' ', 'T') ?? '');
        const idempotencyKey = JSON.stringify([accountId, item.external_id]);
        events.set(idempotencyKey, {
          payload: {
            accountId,
            eventId: item.external_id,
            occurredAt: Number.isFinite(occurredAt)
              ? new Date(occurredAt).toISOString()
              : null,
            profileId: relationships?.profile?.data?.id ?? null,
            metricId: relationships?.metric?.data?.id ?? null,
            properties: attributes.event_properties ?? {}
          },
          // Automatic groups route to the verified registration's subscriptions.
          matchers: [],
          idempotencyKey
        });
      }
      if (!events.size) return reject('event_unsupported', 200);
      return { events: [...events.values()], response: { status: 200, body: '' } };
    }
  })
  .routingMatchers(async () => [])
  .build();

export const smsReceived = SlateTrigger.create(spec, {
  key: 'sms_received',
  name: 'Inbound SMS Received'
})
  .triggerGroup(smsEvents)
  .input(output)
  .output(output)
  .eventAttributes(['accountId', 'profileId', 'metricId'])
  .matches(payload => output.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'sms.received',
    id: JSON.stringify([input.accountId, input.eventId]),
    output: input
  }))
  .build();
