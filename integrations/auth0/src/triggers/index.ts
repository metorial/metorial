import { setTimeout as delay } from 'node:timers/promises';
import { SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Auth0Client, LOG_POLL_REQUEST_TIMEOUT_MS } from '../lib/client';
import { auth0ServiceError } from '../lib/errors';
import { spec } from '../spec';

// https://auth0.com/docs/deploy-monitor/logs/log-event-type-codes
const definitions = [
  { code: 'sdu', key: 'user_deleted', name: 'User Deleted', type: 'user.deleted' },
  {
    code: 'organization_member_added',
    key: 'organization_member_added',
    name: 'Organization Member Added',
    type: 'organization.member.added'
  }
] as const;
const codes = z.enum(['sdu', 'organization_member_added']);
const logId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
// User IDs from external identity providers may contain spaces, slashes or colons.
const identifier = z.string().min(1).max(1024);
const timestamp = z.string().datetime({ offset: true });
const envelope = z.object({ log_id: logId, type: z.string() });
const details = envelope.extend({
  date: timestamp,
  user_id: identifier.or(z.literal('')).nullish(),
  organization_id: identifier.or(z.literal('')).nullish()
});
const output = z.object({
  logId,
  occurredAt: timestamp,
  userId: identifier.optional(),
  organizationId: identifier.optional()
});
const eventSchema = output.extend({ tenant: z.string(), code: codes });
const PAGE_SIZE = 100;
const NORMAL_PAGES = 4;
const CATCH_UP_PAGES = 12;
const POLL_BUDGET_MS = 20_000;
// The Free Management API sustains two requests/second; quota is tenant-wide.
const MIN_REQUEST_SPACING_MS = 550;
const stateSchema = z.object({
  tenant: z.string(),
  from: logId.nullable(),
  next: z.string().url().max(4096).optional(),
  backlog: z.boolean().optional()
});

const tenantDomain = (value: string) => {
  if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/i.test(value))
    throw auth0ServiceError('Auth0 log polling requires a tenant hostname.');
  return value.toLowerCase();
};

const continuation = (value: string | undefined, tenant: string) => {
  const url = value && value.length <= 4096 && URL.canParse(value) ? new URL(value) : null;
  if (
    !url ||
    url.origin !== `https://${tenant}` ||
    url.username ||
    url.password ||
    url.hash ||
    url.pathname !== '/api/v2/logs' ||
    url.searchParams.getAll('from').length !== 1 ||
    !logId.safeParse(url.searchParams.get('from')).success
  ) {
    throw auth0ServiceError('Auth0 returned an invalid log polling continuation.');
  }
  return url;
};

const entries = (items: unknown, maximum: number) => {
  const page = z.array(envelope.passthrough()).max(maximum).safeParse(items);
  if (!page.success) throw auth0ServiceError('Auth0 returned an invalid tenant log page.');
  return page.data;
};
const eventKey = (tenant: string, id: string) => `${tenant}:${id}`;

// https://auth0.com/docs/deploy-monitor/logs/retrieve-log-events-using-mgmt-api
export const tenantLifecycle = triggerGroup(spec, {
  key: 'tenant_lifecycle',
  name: 'Tenant Administrative Lifecycle',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const tenant = tenantDomain(ctx.auth.domain);
      const saved = stateSchema.safeParse(ctx.input.state);
      if (ctx.input.state != null && (!saved.success || saved.data.tenant !== tenant))
        throw auth0ServiceError('Auth0 log polling state does not match this tenant.');
      const client = new Auth0Client({ domain: tenant, token: ctx.auth.token });
      const deadline = Date.now() + POLL_BUDGET_MS;
      let nextRequestAt = 0;
      let quota: { resetAt: number | null } | undefined;
      const readPage = async (query: string) => {
        nextRequestAt = Date.now() + MIN_REQUEST_SPACING_MS;
        const page = await client.pollTenantLogs(query);
        quota = page.quota;
        return page;
      };
      const events = new Map<
        string,
        { payload: z.infer<typeof eventSchema>; idempotencyKey: string }
      >();
      const collect = (raw: z.infer<typeof envelope>) => {
        const code = codes.safeParse(raw.type);
        if (!code.success) return;
        const parsed = details.safeParse(raw);
        if (!parsed.success)
          throw auth0ServiceError('Auth0 returned an invalid lifecycle log.');
        const { log_id, date, user_id, organization_id } = parsed.data;
        const key = eventKey(tenant, log_id);
        events.set(key, {
          idempotencyKey: key,
          payload: {
            tenant,
            logId: log_id,
            code: code.data,
            occurredAt: date,
            userId: user_id || undefined,
            organizationId: organization_id || undefined
          }
        });
      };

      let from = saved.success ? saved.data.from : null;
      let next =
        saved.success && saved.data.next ? continuation(saved.data.next, tenant) : undefined;
      if (next && next.searchParams.get('from') !== from)
        throw auth0ServiceError(
          'Auth0 log polling continuation does not match its saved checkpoint.'
        );
      if (from === null) {
        // On first poll, anchor to the newest indexed log. For an empty tenant,
        // the first subsequently indexed log must itself be considered for delivery.
        const sort = saved.success ? 'log_id:1' : 'log_id:-1';
        const result = await readPage(
          new URLSearchParams({
            page: '0',
            per_page: '1',
            sort
          }).toString()
        );
        const first = entries(result.items, 1)[0];
        if (!saved.success || !first)
          return { events: [], updatedState: { tenant, from: first?.log_id ?? null } };
        from = first.log_id;
        collect(first);
      }

      const cursors = new Set([from]);
      let pageBudget = saved.success && saved.data.backlog ? CATCH_UP_PAGES : NORMAL_PAGES;
      let pending: 'page_budget' | 'time_budget' | 'rate_budget' | undefined = 'page_budget';
      for (let page = 0; page < pageBudget; page++) {
        const resetAt = quota ? (quota.resetAt ?? Number.POSITIVE_INFINITY) + 100 : 0;
        const readyAt = Math.max(nextRequestAt, resetAt);
        if (Math.max(readyAt, Date.now()) + LOG_POLL_REQUEST_TIMEOUT_MS > deadline) {
          pending =
            resetAt + LOG_POLL_REQUEST_TIMEOUT_MS > deadline ? 'rate_budget' : 'time_budget';
          break;
        }
        const wait = readyAt - Date.now();
        if (wait > 0) await delay(wait);
        if (Date.now() + LOG_POLL_REQUEST_TIMEOUT_MS > deadline) {
          pending = 'time_budget';
          break;
        }
        const query =
          next?.search.slice(1) ??
          new URLSearchParams({ from, take: String(PAGE_SIZE) }).toString();
        const result = await readPage(query);
        const logs = entries(result.items, PAGE_SIZE);
        next = continuation(result.nextUrl, tenant);
        const cursor = next.searchParams.get('from')!;
        if (logs.length === 0) {
          if (cursor !== from)
            throw auth0ServiceError('Auth0 advanced an empty log checkpoint.');
          pending = undefined;
          break;
        }
        if (cursors.has(cursor) || cursor !== logs.at(-1)?.log_id)
          throw auth0ServiceError('Auth0 log pagination did not advance to the last log.');
        for (const log of logs) if (log.log_id !== from) collect(log);
        from = cursor;
        cursors.add(cursor);
        if (logs.length === PAGE_SIZE) pageBudget = CATCH_UP_PAGES;
      }
      if (pending)
        ctx.warn({
          reason: `auth0_log_poll_${pending}`,
          message:
            'Auth0 log polling may be behind. The next run will resume from the last processed log; logs that expire before processing cannot be recovered.'
        });
      return {
        events: [...events.values()],
        updatedState: { tenant, from, next: next?.href, ...(pending ? { backlog: true } : {}) }
      };
    }
  })
  .routingMatchers(async ctx => [{ tenant: tenantDomain(ctx.auth.domain) }])
  .build();

export const lifecycleTriggers = definitions.map(({ code, key, name, type }) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(tenantLifecycle)
    .input(eventSchema)
    .output(output)
    .eventAttributes(['userId', 'organizationId'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.code === code;
    })
    .map(async ({ input: { tenant, code: _code, ...data } }) => ({
      type,
      id: eventKey(tenant, data.logId),
      output: data
    }))
    .build()
);
