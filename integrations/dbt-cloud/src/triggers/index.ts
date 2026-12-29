import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  type SlateWebhookTarget,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const text = z.string().min(1);
const numericId = z
  .union([z.string().regex(/^[1-9]\d*$/), z.number().int().positive().safe()])
  .transform(String);
const hookId = z.string().regex(/^wsu_[a-zA-Z0-9]+$/);
const types = ['job.run.started', 'job.run.completed', 'job.run.errored'] as const;
const target = z.object({ baseUrl: text, accountId: z.string().regex(/^[1-9]\d*$/) });
const registration = target.extend({ hookId, secret: text });
const subscription = z.object({
  id: hookId,
  name: text,
  account_id: numericId,
  hmac_secret: text,
  client_url: text,
  active: z.literal(true),
  event_types: z.array(z.string()),
  job_ids: z.tuple([])
});
const data = z.object({
  jobId: numericId,
  runId: numericId,
  projectId: numericId.optional(),
  environmentId: numericId.optional(),
  jobName: text.optional(),
  runStatus: text.optional(),
  runStatusCode: z.number().int().optional()
});
const envelope = z
  .object({
    accountId: numericId,
    webhookId: hookId,
    eventId: text,
    timestamp: z.string().datetime({ offset: true }),
    eventType: text
  })
  .passthrough();
const output = z.object({
  accountId: text,
  jobId: text,
  runId: text,
  projectId: text.optional(),
  environmentId: text.optional(),
  jobName: text.optional(),
  runStatus: text.optional(),
  runStatusCode: z.number().int().optional(),
  timestamp: z.string(),
  payload: z.record(z.string(), z.unknown())
});
const eventSchema = output.extend({ id: text, type: z.enum(types) });
const page = <T extends z.ZodType>(item: T) =>
  z.object({
    data: z.array(item),
    extra: z
      .object({ pagination: z.object({ total_count: z.number().int().nonnegative() }) })
      .optional()
  });
const accountPageSize = 10;
const accountPageCap = 5;
const cleanupPageSize = 100;
const cleanupPageCap = 10;
const identity = (value: z.output<typeof target>) =>
  JSON.stringify([value.baseUrl, value.accountId]);
const httpsUrl = (value: string) => {
  const parsed = z.string().url().safeParse(value);
  if (!parsed.success) throw createApiServiceError('Enter an HTTPS URL for dbt Cloud.');
  const url = new URL(parsed.data);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
    throw createApiServiceError('Use an HTTPS URL without credentials, query, or fragment.');
  return url;
};
const accountClient = (token: string, value: z.output<typeof target>) =>
  new Client({ token, baseUrl: value.baseUrl, accountId: value.accountId });
const ensureAccount = async (client: Client, accountId: string) => {
  const account = parseWithServiceError(
    z.object({ id: numericId }),
    await client.getAccount(),
    'dbt did not confirm the account identity.'
  );
  if (account.id !== accountId) throw createApiServiceError('The dbt account has changed.');
};
async function* listSubscriptions<T extends z.ZodType>(client: Client, row: T) {
  for (let offset = 0; offset < cleanupPageCap * cleanupPageSize; offset += cleanupPageSize) {
    const result = parseWithServiceError(
      page(row),
      await client.listWebhookPage(cleanupPageSize, offset),
      'dbt did not return a valid webhook list.'
    );
    yield result.data;
    if (
      result.extra
        ? offset + result.data.length >= result.extra.pagination.total_count
        : result.data.length < cleanupPageSize
    )
      return;
    if (result.data.length !== cleanupPageSize) break;
  }
  throw createApiServiceError(
    'dbt webhook listing was incomplete; cleanup could not be verified.'
  );
}
const remove = async (client: Client, id: string) => {
  try {
    await client.deleteWebhook(id);
  } catch (error) {
    if (Number(getUpstreamErrorStatus(error)) !== 404) throw error;
    for await (const rows of listSubscriptions(client, z.object({ id: hookId })))
      if (rows.some(hook => hook.id === id)) throw error;
  }
};
const findOwned = async (client: Client, accountId: string, url: string, marker: string) => {
  const found = new Set<string>();
  const row = z.object({ id: hookId, account_id: numericId, name: text, client_url: text });
  for await (const rows of listSubscriptions(client, row))
    for (const hook of rows)
      if (hook.account_id === accountId && hook.client_url === url && hook.name === marker)
        found.add(hook.id);
  return found;
};

const removeOwned = async (client: Client, accountId: string, url: string, marker: string) => {
  const ids = await findOwned(client, accountId, url, marker);
  for (const id of ids) await remove(client, id);
};

export const jobRunEvents = triggerGroup(spec, {
  key: 'job_run_events',
  name: 'Job Run Events',
  description: 'Watch job runs start, complete, or error in your dbt account.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        const baseUrl = httpsUrl(ctx.config.baseUrl).origin;
        const offset = parseWithServiceError(
          z
            .number()
            .int()
            .min(0)
            .max((accountPageCap - 1) * accountPageSize)
            .multipleOf(accountPageSize),
          ctx.input.pageToken ?? 0,
          'Invalid dbt account page token.'
        );
        const client = new Client({ token: ctx.auth.token, baseUrl });
        const result = parseWithServiceError(
          page(z.object({ id: numericId, name: text.optional() })),
          await client.listAccountPage(accountPageSize, offset),
          'dbt did not return a valid account list.'
        );
        const targets: SlateWebhookTarget[] = [];
        for (const account of new Map(result.data.map(a => [a.id, a])).values()) {
          const value = { baseUrl, accountId: account.id };
          try {
            await accountClient(ctx.auth.token, value).listWebhookPage(1, 0);
          } catch (error) {
            if ([403, 404].includes(Number(getUpstreamErrorStatus(error)))) continue;
            throw error;
          }
          targets.push({
            webhookTargetIdentifier: identity(value),
            webhookTargetPayload: value,
            name: account.name ?? `dbt account ${account.id}`,
            metadata: { accountId: account.id },
            targetOwnership: 'multi_user' as const
          });
        }
        const more = result.extra
          ? offset + result.data.length < result.extra.pagination.total_count
          : result.data.length === accountPageSize;
        const isPartial = more && offset + accountPageSize >= accountPageCap * accountPageSize;
        if (isPartial)
          ctx.warn({
            message: 'dbt account discovery capped.',
            reason: 'dbt_cloud_discovery_limit'
          });
        return {
          targets,
          nextPageToken: more && !isPartial ? offset + accountPageSize : null,
          isPartial
        };
      },
      webhookRegister: async ctx => {
        const value = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid dbt webhook target.'
        );
        if (
          value.baseUrl !== httpsUrl(ctx.config.baseUrl).origin ||
          identity(value) !== ctx.input.webhookTargetIdentifier
        )
          throw createApiServiceError(
            'The dbt webhook target does not match the current connection.'
          );
        const client = accountClient(ctx.auth.token, value);
        await ensureAccount(client, value.accountId);
        const url = ctx.input.webhookUrl;
        httpsUrl(url);
        // The callback URL is specific to this registration. A stable marker lets a
        // retry find a hook that became visible after the original request failed.
        const marker = `Job run events ${createHash('sha256')
          .update(JSON.stringify([identity(value), url]))
          .digest('hex')
          .slice(0, 24)}`;
        await removeOwned(client, value.accountId, url, marker);
        let created: unknown;
        try {
          created = await client.createWebhook({
            name: marker,
            clientUrl: url,
            eventTypes: [...types],
            active: true,
            jobIds: []
          });
        } catch (error) {
          await removeOwned(client, value.accountId, url, marker);
          throw error;
        }
        const checked = subscription.safeParse(created);
        if (
          !checked.success ||
          checked.data.account_id !== value.accountId ||
          checked.data.name !== marker ||
          checked.data.client_url !== url ||
          checked.data.event_types.length !== types.length ||
          !types.every(type => checked.data.event_types.includes(type))
        ) {
          await removeOwned(client, value.accountId, url, marker);
          throw createApiServiceError(
            'dbt did not confirm the requested webhook configuration.'
          );
        }
        return {
          webhookRegistrationIdentifier: checked.data.id,
          webhookRegistrationPayload: {
            ...value,
            hookId: checked.data.id,
            secret: checked.data.hmac_secret
          }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid dbt webhook registration.'
        );
        if (saved.baseUrl !== httpsUrl(ctx.config.baseUrl).origin)
          throw createApiServiceError('The dbt webhook belongs to a different instance.');
        const client = accountClient(ctx.auth.token, saved);
        await ensureAccount(client, saved.accountId);
        await remove(client, saved.hookId);
      }
    },
    process: async ctx => {
      const skip = (reason: string, status: number) => {
        ctx.warn({ message: 'dbt delivery ignored.', reason: `dbt_cloud_webhook_${reason}` });
        return skipWebhook(`dbt_cloud_webhook_${reason}`, {
          status,
          ...(status === 405 ? { headers: { Allow: 'POST' } } : {})
        });
      };
      const { request } = ctx.input;
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405);
      const signature = request.headers.get('authorization');
      if (!signature || !/^[a-f0-9]{64}$/.test(signature))
        return skip('signature_invalid', 401);
      const raw = new Uint8Array(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: saved.data.secret,
          payload: raw,
          signature,
          digest: 'hex'
        })
      )
        return skip('signature_invalid', 401);
      let decoded: unknown;
      try {
        decoded = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('json_invalid', 400);
      }
      const parsed = envelope.safeParse(decoded);
      if (!parsed.success) return skip('envelope_invalid', 400);
      const { accountId, webhookId, eventId, timestamp, eventType } = parsed.data;
      if (accountId !== saved.data.accountId || webhookId !== saved.data.hookId)
        return skip('target_mismatch', 403);
      const type = z.enum(types).safeParse(eventType);
      if (!type.success) return skip('event_unsupported', 200);
      // Run fields are documented under data for all three events:
      // https://docs.getdbt.com/docs/deploy/webhooks#examples-of-json-payloads
      // Errored deliveries with top-level run fields are still accepted.
      const run = data.safeParse(
        parsed.data.data ?? (type.data === 'job.run.errored' ? parsed.data : undefined)
      );
      if (!run.success) return skip('envelope_invalid', 400);
      return {
        events: [
          {
            payload: {
              ...run.data,
              id: eventId,
              type: type.data,
              accountId,
              timestamp,
              payload: decoded
            },
            idempotencyKey: eventId,
            matchers: []
          }
        ],
        response: { status: 200 }
      };
    }
  })
  // Automatic webhooks route by the verified account target subscription.
  .routingMatchers(async () => [])
  .build();

export const triggers = (
  [
    ['job_run_started', 'Job Run Started', 'job.run.started'],
    ['job_run_completed', 'Job Run Completed', 'job.run.completed'],
    ['job_run_errored', 'Job Run Errored', 'job.run.errored']
  ] as const
).map(([key, name, type]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(jobRunEvents)
    .input(eventSchema)
    .output(output)
    .matches(payload => eventSchema.safeParse(payload).data?.type === type)
    .eventAttributes(['accountId', 'jobId', 'projectId', 'environmentId', 'runStatus'])
    .map(async ({ input: { id, type, ...output } }) => ({ id, type, output }))
    .build()
);
