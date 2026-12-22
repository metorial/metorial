import { randomBytes } from 'node:crypto';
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
import { Client } from '../lib/client';
import { spec } from '../spec';

// https://docs.followupboss.com/reference/webhooks-post
const events = {
  peopleCreated: ['person_created', 'Person Created', 'person.created'],
  peopleUpdated: ['person_updated', 'Person Updated', 'person.updated'],
  peopleDeleted: ['person_deleted', 'Person Deleted', 'person.deleted'],
  peopleTagsCreated: ['person_tags_added', 'Person Tags Added', 'person.tags_added'],
  peopleStageUpdated: ['person_stage_updated', 'Person Stage Updated', 'person.stage_updated']
} as const;
const eventName = z.enum([
  'peopleCreated',
  'peopleUpdated',
  'peopleDeleted',
  'peopleTagsCreated',
  'peopleStageUpdated'
]);
const numericId = z.number().int().positive();
const profileSchema = z.object({ account: numericId, isOwner: z.boolean() });
const target = z.object({ account: numericId, system: z.string().min(1), event: eventName });
const registration = target.extend({
  hookId: numericId,
  callbackToken: z.string().regex(/^[a-f0-9]{64}$/),
  signingKey: z.string().min(1),
  // Registrations created before exact-URL reconciliation only have the token.
  callbackUrl: z.string().url().optional()
});
const hook = z.object({
  id: numericId,
  event: z.string(),
  status: z.string(),
  url: z.string()
});
const hookPage = z.object({
  webhooks: z.array(hook),
  _metadata: z.object({ total: z.number().int().nonnegative() })
});
const envelope = z.object({ event: z.string().min(1) });
const eventSchema = z.object({
  event: eventName,
  eventId: z.string().uuid(),
  eventCreated: z.string().datetime({ offset: true }),
  resourceIds: z.array(numericId).min(1),
  uri: z.string().url().nullable(),
  data: z
    .object({ tags: z.array(z.string()).optional(), stage: z.string().optional() })
    .passthrough()
    .optional()
});
const receiverParam = 'fub_callback';
const proofParam = 'fub_callback_proof';
const proofFormat = /^[a-f0-9]{64}$/;
const maxAgeMs = (8 * 60 + 5) * 60_000;
const targetIdentifier = ({ account, system, event }: z.infer<typeof target>) =>
  JSON.stringify([account, system, event]);
const invalid = (message: string) => createApiServiceError(message);
const denied = (error: unknown) => [403, 404].includes(getUpstreamErrorStatus(error) ?? 0);

async function removeHook(client: Client, hookId: number) {
  try {
    await client.deleteWebhook(hookId);
  } catch (error) {
    if (
      getUpstreamErrorStatus(error) !== 404 ||
      (await findHook(client, item => item.id === hookId))
    )
      throw error;
  }
}

async function findHook(
  client: Client,
  predicate: (row: z.infer<typeof hook>) => boolean,
  event?: z.infer<typeof eventName>
) {
  for (let offset = 0; offset < 1000; ) {
    const page = parseWithServiceError(
      hookPage,
      await client.listWebhooks({ event, sort: 'id', limit: 100, offset }),
      'Follow Up Boss returned an invalid webhook list.'
    );
    const match = page.webhooks.find(predicate);
    if (match) return match;
    offset += page.webhooks.length;
    if (offset >= page._metadata.total) return undefined;
    if (!page.webhooks.length) break;
  }
  throw invalid('Follow Up Boss did not return a complete webhook list.');
}

export const peopleEvents = triggerGroup(spec, {
  key: 'people_events',
  name: 'People Events',
  description: 'Watch people created, updated, deleted, tagged, or moved to another stage.',
  eventSchema
})
  // Automatic webhook delivery is routed through target subscriptions.
  .routingMatchers(async () => [])
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken != null) throw invalid('Invalid Follow Up Boss target page.');
        const auth = ctx.auth;
        const config = ctx.config;
        if (auth?.authMethod !== 'api_key' || !config?.xSystem || !config.xSystemKey)
          return { targets: [], nextPageToken: null };
        try {
          const profile = parseWithServiceError(
            profileSchema,
            await new Client({ ...auth, ...config }).getMe(),
            'Follow Up Boss returned an invalid account identity.'
          );
          if (!profile.isOwner) return { targets: [], nextPageToken: null };
          return {
            targets: eventName.options.map(event => {
              const payload = { account: profile.account, system: config.xSystem, event };
              return {
                webhookTargetIdentifier: targetIdentifier(payload),
                webhookTargetPayload: payload,
                name: events[event][1],
                metadata: { account: profile.account, event },
                targetOwnership: 'multi_user' as const
              };
            }),
            nextPageToken: null
          };
        } catch (error) {
          if (denied(error)) return { targets: [], nextPageToken: null };
          throw error;
        }
      },
      webhookRegister: async ctx => {
        const config = ctx.config;
        const auth = ctx.auth;
        const requested = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Follow Up Boss webhook target.'
        );
        if (
          auth?.authMethod !== 'api_key' ||
          !config?.xSystemKey ||
          requested.system !== config.xSystem ||
          ctx.input.webhookTargetIdentifier !== targetIdentifier(requested)
        )
          throw invalid(
            'This webhook requires the matching registered system and owner API key.'
          );
        const client = new Client({ ...auth, ...config });
        const profile = profileSchema.safeParse(await client.getMe());
        if (
          !profile.success ||
          !profile.data.isOwner ||
          profile.data.account !== requested.account
        )
          throw invalid('This webhook requires an owner API key for the matching account.');
        const address = z.string().url().safeParse(ctx.input.webhookUrl);
        if (!address.success) throw invalid('Invalid Follow Up Boss webhook URL.');
        const url = new URL(address.data);
        if (url.protocol !== 'https:' || url.username || url.password || url.hash)
          throw invalid('Follow Up Boss requires an HTTPS webhook URL.');
        // Keep a random delivery credential independent of the FUB signing key.
        // A separate ownership proof binds that token to this exact receiver and
        // target so a retry can recover it without using the operation ID.
        url.searchParams.delete(receiverParam);
        url.searchParams.delete(proofParam);
        const receiver = url.toString();
        const ownershipProof = (token: string) =>
          createHmacSignature({
            secret: auth.token,
            payload: JSON.stringify([
              'fub-receiver-v1',
              targetIdentifier(requested),
              receiver,
              token
            ]),
            digest: 'hex'
          });
        const ownedToken = (address: string) => {
          const parsed = z.string().url().safeParse(address);
          if (!parsed.success) return undefined;
          const prior = new URL(parsed.data);
          const tokens = prior.searchParams.getAll(receiverParam);
          const proofs = prior.searchParams.getAll(proofParam);
          const [token] = tokens;
          const [proof] = proofs;
          if (
            tokens.length !== 1 ||
            proofs.length !== 1 ||
            !token ||
            !proof ||
            !proofFormat.test(token) ||
            !proofFormat.test(proof)
          )
            return undefined;
          prior.searchParams.delete(receiverParam);
          prior.searchParams.delete(proofParam);
          if (
            prior.toString() !== receiver ||
            !timingSafeStringEqual(ownershipProof(token), proof)
          )
            return undefined;
          return token;
        };
        const accepted = (hookId: number, callbackUrl: string, callbackToken: string) => ({
          webhookRegistrationIdentifier: String(hookId),
          webhookRegistrationPayload: {
            ...requested,
            hookId,
            callbackToken,
            callbackUrl,
            signingKey: config.xSystemKey
          }
        });
        const existing = await findHook(
          client,
          row => row.event === requested.event && ownedToken(row.url) !== undefined,
          requested.event
        );
        if (existing) {
          const token = ownedToken(existing.url);
          if (token && existing.status === 'Active')
            return accepted(existing.id, existing.url, token);
          await removeHook(client, existing.id);
        }
        const callbackToken = randomBytes(32).toString('hex');
        url.searchParams.set(receiverParam, callbackToken);
        url.searchParams.set(proofParam, ownershipProof(callbackToken));
        const callbackUrl = url.toString();
        const acceptCreated = (hookId: number) => accepted(hookId, callbackUrl, callbackToken);
        const findExact = () =>
          findHook(
            client,
            row => row.url === callbackUrl && row.event === requested.event,
            requested.event
          );
        let result: unknown;
        try {
          result = await client.createWebhook({ event: requested.event, url: callbackUrl });
        } catch (error) {
          const status = getUpstreamErrorStatus(error);
          if (status && status >= 400 && status < 500) throw error;
          // A timeout may already have created a good subscription. Adopt the
          // exact active hook instead of deleting it and consuming another slot.
          const recovered = await findExact();
          if (recovered?.status === 'Active') return acceptCreated(recovered.id);
          if (recovered) await removeHook(client, recovered.id);
          throw error;
        }
        const confirmed = hook.safeParse(result);
        if (
          confirmed.success &&
          confirmed.data.event === requested.event &&
          confirmed.data.status === 'Active' &&
          confirmed.data.url === callbackUrl
        )
          return acceptCreated(confirmed.data.id);
        const createdId = z.object({ id: numericId }).safeParse(result);
        try {
          const exact = await findExact().catch(error => {
            if (!createdId.success) throw error;
            return undefined;
          });
          if (exact?.status === 'Active') return acceptCreated(exact.id);
          const id = exact?.id ?? (createdId.success ? createdId.data.id : undefined);
          if (id !== undefined) await removeHook(client, id);
        } catch {
          throw invalid(
            'Webhook registration failed and Follow Up Boss cleanup could not be confirmed.'
          );
        }
        throw invalid('Follow Up Boss did not confirm the requested webhook configuration.');
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Follow Up Boss webhook.'
        );
        const config = ctx.config;
        const auth = ctx.auth;
        if (
          auth?.authMethod !== 'api_key' ||
          !config?.xSystemKey ||
          config.xSystem !== saved.system
        )
          throw invalid(
            'This webhook requires the matching registered system and owner API key.'
          );
        const client = new Client({ ...auth, ...config });
        const profile = profileSchema.safeParse(await client.getMe());
        if (
          !profile.success ||
          !profile.data.isOwner ||
          profile.data.account !== saved.account
        )
          throw invalid('This webhook belongs to a different Follow Up Boss account.');
        const row = await findHook(client, item => item.id === saved.hookId);
        if (!row) return;
        const url = z.string().url().safeParse(row.url);
        if (
          !url.success ||
          row.event !== saved.event ||
          (saved.callbackUrl !== undefined && row.url !== saved.callbackUrl) ||
          new URL(url.data).searchParams.get(receiverParam) !== saved.callbackToken
        )
          throw invalid(
            'The Follow Up Boss webhook configuration changed; it was not deleted.'
          );
        await removeHook(client, saved.hookId);
      }
    },
    process: async ctx => {
      const reject = (reason: string, status: number) => {
        ctx.warn({ message: 'Follow Up Boss webhook ignored.', reason });
        return skipWebhook(`follow_up_boss_webhook_${reason}`, {
          status,
          body: '',
          ...(status === 405 && { headers: { Allow: 'POST' } })
        });
      };
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('invalid_registration', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST') return reject('method', 405);
      const signature = request.headers.get('FUB-Signature');
      if (!signature || !/^[a-f0-9]{64}$/.test(signature))
        return reject('signature_invalid', 401);
      const raw = await request.arrayBuffer();
      if (
        !verifyHmacSignature({
          algorithm: 'sha256',
          digest: 'hex',
          secret: saved.data.signingKey,
          payload: Buffer.from(raw).toString('base64'),
          signature
        })
      )
        return reject('signature_invalid', 401);
      const tokens = new URL(request.url).searchParams.getAll(receiverParam);
      const [token] = tokens;
      if (
        tokens.length !== 1 ||
        !token ||
        !timingSafeStringEqual(token, saved.data.callbackToken)
      )
        return reject('registration_mismatch', 403);
      let payload: unknown;
      try {
        payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return reject('invalid_json', 400);
      }
      const base = envelope.safeParse(payload);
      if (!base.success) return reject('invalid_envelope', 400);
      if (!eventName.safeParse(base.data.event).success)
        return reject('unsupported_event', 200);
      if (base.data.event !== saved.data.event) return reject('event_mismatch', 403);
      const parsed = eventSchema.safeParse(payload);
      if (!parsed.success) return reject('invalid_envelope', 400);
      const age = Date.now() - Date.parse(parsed.data.eventCreated);
      if (!Number.isFinite(age) || age < -300_000 || age > maxAgeMs)
        return reject('timestamp_outside_window', 401);
      return {
        events: [{ payload: parsed.data, idempotencyKey: parsed.data.eventId, matchers: [] }],
        response: { status: 204, body: null }
      };
    }
  })
  .build();

const output = eventSchema.omit({ event: true });

export const peopleTriggers = eventName.options.map(event => {
  const [key, name, type] = events[event];
  return SlateTrigger.create(spec, { key, name })
    .triggerGroup(peopleEvents)
    .input(eventSchema)
    .output(output)
    .eventAttributes(['resourceIds'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.event === event;
    })
    .map(async ctx => {
      const { eventId, eventCreated, resourceIds, uri, data } = ctx.input;
      return { type, id: eventId, output: { eventId, eventCreated, resourceIds, uri, data } };
    })
    .build();
});
