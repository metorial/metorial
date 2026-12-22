import { createHash, randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  type SlateWebhookTarget,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { PrintMailClient } from '../lib/client';
import { spec } from '../spec';

const resourceTypes = ['letter', 'postcard', 'cheque', 'self_mailer', 'contact'] as const;
const actions = ['created', 'updated'] as const;
const eventTypes = resourceTypes.flatMap(resource =>
  actions.map(action => `${resource}.${action}`)
);
const target = z.object({
  credentialId: z.string().regex(/^[a-f0-9]{64}$/),
  live: z.boolean()
});
const hookId = z.string().regex(/^webhook_[A-Za-z0-9_-]+$/);
const secretSchema = z.string().min(20).regex(/^\S+$/);
const registration = target.extend({ hookId, secret: secretSchema });
const hookIdentity = z.object({
  id: hookId,
  object: z.literal('webhook'),
  live: z.boolean(),
  url: z.string(),
  secret: secretSchema
});
const webhook = hookIdentity.extend({
  enabled: z.boolean(),
  enabledEvents: z.array(z.string()),
  payloadFormat: z.string()
});
const attemptMetadata = z.object({ callbackRegistrationAttempt: z.string() });
const attemptHook = hookIdentity.extend({ metadata: attemptMetadata });
const createdWebhook = webhook.extend({ metadata: attemptMetadata });
type Attempt = { url: string; live: boolean; marker: string; secret: string };
const listPage = z.object({
  data: z.array(
    z.object({
      id: hookId,
      live: z.boolean(),
      url: z.unknown().optional(),
      metadata: z.unknown().optional()
    })
  ),
  skip: z.number().int().nonnegative(),
  totalCount: z.number().int().nonnegative()
});
const envelope = z.object({ type: z.string().min(1), data: z.unknown() });
const resource = z.object({
  id: z.string().min(1),
  object: z.enum(resourceTypes),
  live: z.boolean(),
  status: z.string().nullish(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true })
});
const event = z.object({
  resourceId: z.string().min(1),
  resourceType: z.enum(resourceTypes),
  action: z.enum(actions),
  live: z.boolean(),
  status: z.string().nullable(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true })
});
type Event = z.infer<typeof event>;
const eventType = (item: Event) => `${item.resourceType}.${item.action}`;
const eventId = (item: Event) =>
  `${eventType(item)}:${item.resourceId}:${item.action === 'created' ? item.createdAt : item.updatedAt}`;
const targetId = (scope: z.infer<typeof target>) =>
  `${scope.live ? 'live' : 'test'}:${scope.credentialId}`;
const fail = (message: string) =>
  createApiServiceError(message, { reason: 'postgrid_webhooks' });
const statusIs = (error: unknown, status: number) => getUpstreamErrorStatus(error) === status;

// Print & Mail does not expose a current-organization identity for arbitrary API keys.
// Isolate each credential/mode; never save the API key itself in a registration.
const connection = (token: string) => {
  if (!/^(live|test)_sk\S+$/.test(token)) return null;
  return {
    live: token.startsWith('live_sk'),
    credentialId: createHash('sha256').update(token).digest('hex')
  };
};
const checkScope = (token: string, saved: z.infer<typeof target>) => {
  const current = connection(token);
  if (!current || targetId(current) !== targetId(saved))
    throw fail('This PostGrid webhook belongs to a different Print & Mail API key or mode.');
};
const readPage = async (
  client: PrintMailClient,
  live: boolean,
  skip: number,
  limit: number,
  search?: string
) => {
  const page = parseWithServiceError(
    listPage,
    await client.listWebhooks(
      search === undefined ? { skip, limit } : { skip, limit, search }
    ),
    'PostGrid returned an invalid webhook list.'
  );
  if (page.skip !== skip || page.data.some(hook => hook.live !== live))
    throw fail('PostGrid returned a webhook list for a different page or mode.');
  return page;
};
const deleteWebhook = async (client: PrintMailClient, id: string) => {
  const deleted = await client.deleteWebhook(id);
  if (deleted?.id !== id || deleted?.object !== 'webhook' || deleted?.deleted !== true)
    throw fail('PostGrid did not confirm webhook deletion.');
};
const ownsAttempt = (hook: z.infer<typeof attemptHook>, attempt: Attempt) =>
  hook.live === attempt.live &&
  hook.url === attempt.url &&
  hook.metadata.callbackRegistrationAttempt === attempt.marker &&
  timingSafeStringEqual(hook.secret, attempt.secret);

const confirmAttempt = async (client: PrintMailClient, id: string, attempt: Attempt) => {
  let existing: unknown;
  try {
    existing = await client.getWebhook(id);
  } catch (error) {
    if (statusIs(error, 403) || statusIs(error, 404)) return false;
    throw error;
  }
  const hook = attemptHook.safeParse(existing);
  return hook.success && hook.data.id === id && ownsAttempt(hook.data, attempt);
};

const rollbackCreation = async (token: string, attempt: Attempt, result: unknown) => {
  // Keep failed registration bounded even when the create response is lost.
  const client = new PrintMailClient(token, 4_000);
  const hint = z.object({ id: hookId }).safeParse(result);
  if (hint.success && (await confirmAttempt(client, hint.data.id, attempt))) {
    await deleteWebhook(client, hint.data.id);
    return true;
  }

  const limit = 100;
  const search = JSON.stringify({ 'metadata.callbackRegistrationAttempt': attempt.marker });
  let skip = 0;
  let total: number | undefined;
  const seen = new Set<string>();
  for (let index = 0; index < 3; index++) {
    const page = await readPage(client, attempt.live, skip, limit, search);
    total ??= page.totalCount;
    if (
      page.totalCount !== total ||
      page.data.length > limit ||
      skip + page.data.length > total
    )
      return false;
    for (const hook of page.data) {
      if (seen.has(hook.id)) return false;
      seen.add(hook.id);
    }
    const candidates = page.data.filter(hook => {
      const metadata = attemptMetadata.safeParse(hook.metadata);
      return (
        hook.url === attempt.url &&
        metadata.success &&
        metadata.data.callbackRegistrationAttempt === attempt.marker
      );
    });
    // The list (or an ID from a malformed create response) is only a hint.
    if (candidates.length > 1) return false;
    const candidate = candidates[0];
    if (candidate) {
      if (!(await confirmAttempt(client, candidate.id, attempt))) return false;
      await deleteWebhook(client, candidate.id);
      return true;
    }
    if (!page.data.length) return false;
    skip += page.data.length;
    if (skip === total) return false;
  }
  return false;
};

const verifyAbsent = async (client: PrintMailClient, saved: z.infer<typeof registration>) => {
  let skip = 0;
  let total: number | undefined;
  const seen = new Set<string>();
  for (let index = 0; index < 10; index++) {
    const page = await readPage(client, saved.live, skip, 100);
    total ??= page.totalCount;
    if (
      page.totalCount !== total ||
      skip + page.data.length > total ||
      (skip < total && !page.data.length)
    )
      break;
    for (const hook of page.data) {
      if (hook.id === saved.hookId || seen.has(hook.id))
        throw fail('Could not confirm removal of the PostGrid webhook.');
      seen.add(hook.id);
    }
    skip += page.data.length;
    if (skip === total) return;
  }
  throw fail('Could not confirm removal of the PostGrid webhook.');
};

export const mailingEvents = triggerGroup(spec, {
  key: 'mailing_events',
  name: 'Print & Mail Events',
  description: 'Watch orders and contacts created or updated in PostGrid Print & Mail.',
  eventSchema: event
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ({ auth, input }) => {
        if (input.pageToken != null) throw fail('Invalid PostGrid webhook target page token.');
        const scope = connection(auth.token);
        const targets: SlateWebhookTarget[] = [];
        if (scope) {
          try {
            await readPage(new PrintMailClient(auth.token), scope.live, 0, 1);
            targets.push({
              webhookTargetIdentifier: targetId(scope),
              webhookTargetPayload: scope,
              targetOwnership: 'single_user' as const,
              name: `PostGrid Print & Mail (${scope.live ? 'live' : 'test'})`,
              metadata: { live: scope.live }
            });
          } catch (error) {
            if (!statusIs(error, 403) && !statusIs(error, 404)) throw error;
          }
        }
        return { targets, nextPageToken: null };
      },
      webhookRegister: async ctx => {
        const { auth, input } = ctx;
        const scope = parseWithServiceError(
          target,
          input.webhookTargetPayload,
          'Invalid PostGrid webhook target.'
        );
        checkScope(auth.token, scope);
        if (input.webhookTargetIdentifier !== targetId(scope))
          throw fail('Invalid PostGrid webhook target identifier.');
        if (!z.url({ protocol: /^https$/ }).safeParse(input.webhookUrl).success)
          throw fail('PostGrid requires an HTTPS webhook URL.');
        const client = new PrintMailClient(auth.token);
        const attempt: Attempt = {
          url: input.webhookUrl,
          live: scope.live,
          marker: randomBytes(16).toString('hex'),
          secret: randomBytes(32).toString('hex')
        };
        const rollback = async (result?: unknown) => {
          try {
            if (await rollbackCreation(auth.token, attempt, result)) return;
          } catch {
            // Report the create failure, not an unsuccessful cleanup's secondary error.
          }
          ctx.warn({
            message: 'Could not confirm cleanup of the PostGrid webhook creation attempt.',
            reason: 'postgrid_webhook_creation_cleanup_unconfirmed'
          });
        };
        let result: unknown;
        try {
          result = await client.createWebhook({
            url: attempt.url,
            enabledEvents: eventTypes,
            payloadFormat: 'json',
            secret: attempt.secret,
            metadata: { callbackRegistrationAttempt: attempt.marker }
          });
        } catch (error) {
          const status = getUpstreamErrorStatus(error);
          // Transport failures, timeouts, and server errors can occur after creation.
          if (status === undefined || status === 408 || status >= 500) await rollback();
          throw error;
        }
        const parsed = createdWebhook.safeParse(result);
        if (
          !parsed.success ||
          !ownsAttempt(parsed.data, attempt) ||
          !parsed.data.enabled ||
          parsed.data.payloadFormat !== 'json' ||
          parsed.data.enabledEvents.length !== eventTypes.length ||
          !eventTypes.every(type => parsed.data.enabledEvents.includes(type))
        ) {
          await rollback(result);
          throw fail('PostGrid did not confirm the requested webhook configuration.');
        }
        return {
          webhookRegistrationIdentifier: parsed.data.id,
          webhookRegistrationPayload: {
            ...scope,
            hookId: parsed.data.id,
            secret: attempt.secret
          }
        };
      },
      webhookUnregister: async ({ auth, input }) => {
        const saved = parseWithServiceError(
          registration,
          input.webhookRegistrationPayload,
          'Invalid saved PostGrid webhook registration.'
        );
        const current = connection(auth.token);
        if (!current || current.live !== saved.live)
          throw fail('This PostGrid webhook belongs to a different Print & Mail mode.');
        const client = new PrintMailClient(auth.token);
        if (current.credentialId !== saved.credentialId) {
          // A rotated key can clean up only if it can inspect the exact hook.
          // A 404 from an unrecognized key does not prove that the hook is gone.
          const existing = parseWithServiceError(
            webhook,
            await client.getWebhook(saved.hookId),
            'PostGrid did not return the saved webhook.'
          );
          if (
            existing.id !== saved.hookId ||
            existing.live !== saved.live ||
            !timingSafeStringEqual(saved.secret, existing.secret)
          )
            throw fail('This PostGrid webhook belongs to a different registration.');
        }
        try {
          await deleteWebhook(client, saved.hookId);
        } catch (error) {
          if (!statusIs(error, 404)) throw error;
          await verifyAbsent(client, saved);
        }
      }
    },
    process: async ctx => {
      const { request } = ctx.input;
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn({ message: 'Ignored PostGrid webhook.', reason });
        return skipWebhook(`postgrid_webhook_${reason}`, { status, body: '', headers });
      };
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST') return reject('method_invalid', 405, { Allow: 'POST' });
      const header = request.headers.get('postgrid-signature');
      if (!header) return reject('signature_missing', 401);
      const parts = header.split(',').map(part => part.trim());
      const timestamps = parts.filter(part => /^t=\d{13}$/.test(part));
      const signatures = parts.filter(part => /^v1=[a-f0-9]{64}$/.test(part));
      if (
        timestamps.length !== 1 ||
        !signatures.length ||
        parts.length !== 1 + signatures.length
      )
        return reject('signature_invalid', 401);
      const timestamp = timestamps[0]!.slice(2);
      // The signed timestamp is the request time, not the resource update time.
      if (Math.abs(Date.now() - Number(timestamp)) > 300_000)
        return reject('signature_stale', 401);
      let raw: Buffer;
      try {
        raw = Buffer.from(await request.arrayBuffer());
      } catch {
        return reject('body_invalid', 400);
      }
      const signed = Buffer.concat([Buffer.from(`${timestamp}.`), raw]);
      if (
        !signatures.some(signature =>
          verifyHmacSignature({
            secret: saved.data.secret,
            payload: signed,
            signature,
            digest: 'hex',
            prefix: 'v1='
          })
        )
      )
        return reject('signature_invalid', 401);
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return reject('body_invalid', 400);
      }
      const notice = envelope.safeParse(body);
      if (!notice.success) return reject('payload_invalid', 400);
      if (!eventTypes.includes(notice.data.type)) return reject('event_unsupported', 200);
      const item = resource.safeParse(notice.data.data);
      if (!item.success) return reject('payload_invalid', 400);
      const action =
        notice.data.type === `${item.data.object}.created` ? 'created' : 'updated';
      if (
        notice.data.type !== `${item.data.object}.${action}` ||
        !item.data.id.startsWith(`${item.data.object}_`)
      )
        return reject('payload_invalid', 400);
      // PostGrid does not put the hook ID in the notification; the per-hook
      // secret proves its registration, and the signed resource confirms mode.
      if (item.data.live !== saved.data.live) return reject('mode_mismatch', 403);
      const payload = {
        resourceId: item.data.id,
        resourceType: item.data.object,
        action,
        live: item.data.live,
        status: item.data.status ?? null,
        createdAt: item.data.createdAt,
        updatedAt: item.data.updatedAt
      } satisfies Event;
      return {
        // Automatic groups route by the webhook target subscription.
        events: [{ payload, matchers: [], idempotencyKey: eventId(payload) }],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => []) // Automatic delivery uses target subscriptions.
  .build();

export const mailingTriggers = eventTypes.map(type =>
  SlateTrigger.create(spec, {
    key: type.replace('.', '_'),
    name: type
      .split(/[._]/)
      .map(word => word.charAt(0).toUpperCase() + word.slice(1))
      .join(' '),
    description: `A PostGrid ${type.split('.')[0]!.replace('_', ' ')} was ${type.split('.')[1]}.`
  })
    .triggerGroup(mailingEvents)
    .input(event)
    .output(event)
    .eventAttributes(['resourceId', 'resourceType', 'live', 'status'])
    .matches(payload => {
      const parsed = event.safeParse(payload);
      return parsed.success && eventType(parsed.data) === type;
    })
    .map(async ({ input }) => ({ type, id: eventId(input), output: input }))
    .build()
);
