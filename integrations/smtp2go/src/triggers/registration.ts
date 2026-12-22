import { createHash, randomBytes } from 'node:crypto';
import { createApiServiceError, getUpstreamErrorStatus, isApiErrorRecord } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';

export const emailEvents = [
  'delivered',
  'unsubscribe',
  'spam',
  'bounce',
  'processed',
  'reject',
  'click',
  'open'
] as const;
export const smsEvents = [
  'delivered',
  'failed',
  'rejected',
  'sending',
  'submitted',
  'opt-out'
] as const;

const region = z.enum([
  'https://api.smtp2go.com/v3',
  'https://us-api.smtp2go.com/v3',
  'https://eu-api.smtp2go.com/v3',
  'https://au-api.smtp2go.com/v3'
]);
const secretSchema = z.string().regex(/^[a-f0-9]{64}$/);
const receiveUrl = z.url().refine(value => {
  if (!URL.canParse(value)) return false;
  const parsed = new URL(value);
  return parsed.protocol === 'https:' && !parsed.username && !parsed.password && !parsed.hash;
});
export const hookId = z.union([
  z.number().int().positive(),
  z
    .string()
    .regex(/^[1-9]\d*$/)
    .transform(Number)
    .pipe(z.number().int().positive())
]);
const target = z.object({ baseUrl: region });
export const registration = target.extend({
  id: hookId,
  url: receiveUrl,
  secret: secretSchema,
  owner: secretSchema
});
const identity = z.object({ id: hookId, url: z.string().min(1) });
const webhookRow = identity
  .extend({
    auth_header_type: z.unknown().optional(),
    auth_header_value: z.unknown().optional()
  })
  .passthrough();
const configuration = identity.extend({
  events: z.array(z.string()),
  sms_events: z.array(z.string()),
  output_format: z.literal('json'),
  disabled: z.literal(false).optional(),
  auth_header_type: z.literal('bearer').optional(),
  auth_header_value: z.string().optional()
});
const hookRows = z.array(webhookRow);
const permissions = z.array(z.string());
const lifecyclePaths = ['/webhook/view', '/webhook/add', '/webhook/remove'] as const;
const sameEvents = (actual: string[], expected: readonly string[]) =>
  actual.length === expected.length && expected.every(event => actual.includes(event));
const hasAttemptBearer = (
  hook: { auth_header_type?: unknown; auth_header_value?: unknown },
  secret: string
) => hook.auth_header_type === 'bearer' && hook.auth_header_value === secret;
const contradictsAttemptBearer = (
  hook: { auth_header_type?: unknown; auth_header_value?: unknown },
  secret: string
) =>
  (hook.auth_header_type !== undefined && hook.auth_header_type !== 'bearer') ||
  (hook.auth_header_value !== undefined && hook.auth_header_value !== secret);
const body = (result: unknown) => (isApiErrorRecord(result) ? result.data : undefined);
const ownerProof = (token: string, secret: string) =>
  createHash('sha256')
    .update(JSON.stringify([secret, token]))
    .digest('hex');
const targetIdentifier = (baseUrl: string, token: string) =>
  `account:${baseUrl}:${ownerProof(token, 'smtp2go-trigger-target-v1')}`;
const serviceError = (reason: string) =>
  createApiServiceError(reason, { reason: 'smtp2go_webhook_lifecycle' });

type Connection = { auth: { token: string }; config: { baseUrl: z.infer<typeof region> } };
const clientFor = ({ auth, config }: Connection) =>
  new Client({ token: auth.token, baseUrl: config.baseUrl });

async function missingPermissions(client: Client) {
  const result = permissions.safeParse(body(await client.getApiPermissions()));
  if (!result.success)
    throw serviceError('SMTP2GO returned an invalid API key permissions list.');
  const granted = new Set(result.data);
  return lifecyclePaths.filter(path => !granted.has(path));
}

async function listHooks(client: Client) {
  const data = body(await client.viewWebhooks());
  if (Array.isArray(data) || (isApiErrorRecord(data) && 'webhooks' in data)) {
    const list = hookRows.safeParse(Array.isArray(data) ? data : data.webhooks);
    if (!list.success) throw serviceError('SMTP2GO returned an invalid webhook list.');
    return { hooks: list.data, complete: true };
  }
  // The documented single-hook response proves that hook exists; only a list proves absence.
  const single = webhookRow.safeParse(data);
  if (!single.success) throw serviceError('SMTP2GO returned an invalid webhook list.');
  return { hooks: [single.data], complete: false };
}

export async function listTargets(ctx: Connection & { input: { pageToken?: string | null } }) {
  if (ctx.input.pageToken != null)
    throw serviceError('SMTP2GO webhook discovery is not paginated.');
  try {
    const client = clientFor(ctx);
    if ((await missingPermissions(client)).length > 0)
      return { targets: [], nextPageToken: null };
    await listHooks(client);
  } catch (error) {
    if (
      [403, 404].includes(getUpstreamErrorStatus(error) ?? 0) ||
      (isApiErrorRecord(error) &&
        isApiErrorRecord(error.data) &&
        error.data.upstreamCode === 'E_ApiResponseCodes.ENDPOINT_PERMISSION_DENIED')
    )
      return { targets: [], nextPageToken: null };
    throw error;
  }
  const { baseUrl } = ctx.config;
  return {
    targets: [
      {
        webhookTargetIdentifier: targetIdentifier(baseUrl, ctx.auth.token),
        name: 'Connected SMTP2GO account',
        metadata: {},
        webhookTargetPayload: { baseUrl },
        targetOwnership: 'single_user' as const
      }
    ],
    nextPageToken: null
  };
}

export async function register(
  ctx: Connection & {
    input: {
      webhookTargetPayload: unknown;
      webhookTargetIdentifier: string;
      webhookUrl: string;
    };
  }
) {
  const { baseUrl } = ctx.config;
  const supplied = target.safeParse(ctx.input.webhookTargetPayload);
  const url = receiveUrl.safeParse(ctx.input.webhookUrl);
  if (
    !supplied.success ||
    supplied.data.baseUrl !== baseUrl ||
    ctx.input.webhookTargetIdentifier !== targetIdentifier(baseUrl, ctx.auth.token)
  )
    throw serviceError('The selected SMTP2GO endpoint does not match the connection.');
  if (!url.success)
    throw serviceError('SMTP2GO event delivery requires an HTTPS webhook URL.');

  const client = clientFor(ctx);
  const missing = await missingPermissions(client);
  if (missing.length > 0)
    throw serviceError(
      `Grant these SMTP2GO API key permissions before enabling events: ${missing.join(', ')}.`
    );
  const before = await listHooks(client);
  if (before.hooks.some(hook => hook.url === url.data))
    throw serviceError('An SMTP2GO webhook already uses this delivery URL.');

  const secret = randomBytes(32).toString('hex');
  const created = body(
    await client.addWebhook({
      url: url.data,
      outputType: 'json',
      events: [...emailEvents],
      smsEventTypes: [...smsEvents],
      authorizationHeader: `Bearer ${secret}`
    })
  );
  const id = hookId.safeParse(isApiErrorRecord(created) ? created.id : undefined);
  const preExisting = new Set(before.hooks.map(hook => hook.id));
  if (id.success && preExisting.has(id.data))
    throw serviceError('SMTP2GO returned an existing webhook ID; no webhook was removed.');

  const isExpected = (value: z.infer<typeof configuration>) =>
    value.url === url.data &&
    sameEvents(value.events, emailEvents) &&
    sameEvents(value.sms_events, smsEvents);
  const parsed = configuration.safeParse(created);
  const validated =
    parsed.success && isExpected(parsed.data) && !contradictsAttemptBearer(parsed.data, secret)
      ? parsed.data
      : undefined;
  // Absence from a singleton view does not prove that the ID was available.
  const exactCreate =
    validated && (before.complete || hasAttemptBearer(validated, secret))
      ? validated
      : undefined;
  let observed: Awaited<ReturnType<typeof listHooks>> | undefined;
  try {
    if (!validated) throw serviceError('SMTP2GO returned unexpected webhook settings.');
    if (!hasAttemptBearer(validated, secret)) {
      // The documented create example does not echo either auth field. Require
      // an exact read-back of the stored bearer configuration before activating.
      observed = await listHooks(client);
      const matching = observed.hooks.filter(
        hook => hook.id === validated.id && hook.url === url.data
      );
      const stored = configuration.safeParse(matching[0]);
      if (
        matching.length !== 1 ||
        !stored.success ||
        !isExpected(stored.data) ||
        !hasAttemptBearer(stored.data, secret)
      )
        throw serviceError('SMTP2GO did not confirm the stored webhook bearer configuration.');
    }
    return {
      webhookRegistrationIdentifier: String(validated.id),
      webhookRegistrationPayload: {
        baseUrl,
        id: validated.id,
        url: url.data,
        secret,
        owner: ownerProof(ctx.auth.token, secret)
      }
    };
  } catch (error) {
    const unverified = () =>
      serviceError(
        'SMTP2GO webhook activation failed and its ownership could not be verified. No webhook was removed.'
      );
    if (!observed && !exactCreate) {
      try {
        observed = await listHooks(client);
      } catch {
        throw unverified();
      }
    }

    const rows = observed?.hooks ?? [];
    const candidates = rows.filter(
      hook => hook.url === url.data && hasAttemptBearer(hook, secret)
    );
    const [stored] = candidates;
    if (candidates.length > 1) throw unverified();
    if (stored) {
      if (
        preExisting.has(stored.id) ||
        rows.filter(hook => hook.id === stored.id).length !== 1
      )
        throw unverified();
      await client.removeWebhook({ webhookId: String(stored.id) });
      throw error;
    }

    // Do not fall back to the create response if read-back shows changed
    // configuration or authoritatively says that the returned ID is absent.
    const echoes = exactCreate ? rows.filter(hook => hook.id === exactCreate.id) : [];
    if (
      !exactCreate ||
      echoes.length > 1 ||
      (observed?.complete && echoes.length === 0) ||
      echoes.some(hook => hook.url !== url.data || contradictsAttemptBearer(hook, secret))
    )
      throw unverified();
    await client.removeWebhook({ webhookId: String(exactCreate.id) });
    throw error;
  }
}

export async function unregister(
  ctx: Connection & { input: { webhookRegistrationPayload: unknown } }
) {
  const result = registration.safeParse(ctx.input.webhookRegistrationPayload);
  if (!result.success)
    throw serviceError('The saved SMTP2GO webhook registration is invalid.');
  const saved = result.data;
  if (saved.baseUrl !== ctx.config.baseUrl)
    throw serviceError('The SMTP2GO API region does not match the saved webhook.');
  const client = clientFor(ctx);
  const before = await listHooks(client);
  if (!before.hooks.some(hook => hook.id === saved.id && hook.url === saved.url)) {
    if (
      before.complete &&
      !before.hooks.some(hook => hook.id === saved.id) &&
      saved.owner === ownerProof(ctx.auth.token, saved.secret)
    )
      return;
    throw serviceError('The SMTP2GO credentials could not confirm the registered webhook.');
  }
  try {
    await client.removeWebhook({ webhookId: String(saved.id) });
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;
    const after = await listHooks(client);
    if (!after.complete || after.hooks.some(hook => hook.id === saved.id)) throw error;
  }
}
