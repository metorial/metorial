import { SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { OktaClient } from '../lib/client';
import { oktaServiceError } from '../lib/errors';
import { spec } from '../spec';

const userTypes = [
  'user.lifecycle.create',
  'user.lifecycle.activate',
  'user.lifecycle.deactivate',
  'user.lifecycle.suspend',
  'user.lifecycle.unsuspend',
  'user.lifecycle.delete.completed'
] as const;
const membershipTypes = ['group.user_membership.add', 'group.user_membership.remove'] as const;
const types = [...userTypes, ...membershipTypes] as const;
const userType = z.enum(userTypes);
const membershipType = z.enum(membershipTypes);
const eventType = z.enum(types);
const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const date = z.string().datetime({ offset: true });
const initialFilter = `(${types.map(type => `eventType eq "${type}"`).join(' or ')}) and outcome.result eq "SUCCESS"`;
const envelope = z.object({
  eventType: z.string(),
  outcome: z.object({ result: z.string() })
});
const record = envelope.extend({
  uuid: z.string().uuid(),
  published: date,
  target: z.array(z.object({ id, type: z.string() })).nullish()
});
const output = z.object({
  eventId: z.string().uuid(),
  published: date,
  eventType,
  userIds: z.array(id),
  groupIds: z.array(id)
});
const eventSchema = output.extend({ org: z.string().url() });
const stateSchema = z.object({ org: z.string().url(), next: z.string().url().max(8192) });

const orgOrigin = (value: string) => {
  let url = URL.canParse(value) ? new URL(value) : null;
  if (
    !url ||
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/'
  ) {
    throw oktaServiceError('Okta System Log requires an HTTPS organization origin.');
  }
  return url.origin;
};

const boundOrigin = (configured: string, authenticated?: string) => {
  const org = orgOrigin(configured);
  if (authenticated && orgOrigin(authenticated) !== org)
    throw oktaServiceError(
      'Okta System Log organization does not match the OAuth connection.'
    );
  return org;
};

const continuation = (value: string | null, org: string) => {
  let url = value && value.length <= 8192 && URL.canParse(value) ? new URL(value) : null;
  const sort = url?.searchParams.getAll('sortOrder') ?? [];
  const until = url?.searchParams.getAll('until') ?? [];
  const filter = url?.searchParams.getAll('filter') ?? [];
  if (
    !url ||
    url.origin !== org ||
    url.username ||
    url.password ||
    url.hash ||
    url.pathname !== '/api/v1/logs' ||
    url.searchParams.getAll('after').length !== 1 ||
    !url.searchParams.get('after') ||
    until.length > 1 ||
    (until.length === 1 && until[0] !== '') ||
    sort.length > 1 ||
    (sort.length === 1 && sort[0] !== 'ASCENDING') ||
    filter.length > 1 ||
    (filter[0] !== undefined && filter[0] !== '' && filter[0] !== initialFilter)
  ) {
    throw oktaServiceError('Okta returned an invalid System Log polling continuation.');
  }
  // Follow the provider's opaque cursor verbatim; a link can omit default
  // parameters, so the lifecycle/outcome allowlist is always applied locally.
  return url;
};

const eventKey = (org: string, eventId: string) => `${org}:${eventId}`;

// https://developer.okta.com/docs/reference/system-log-query/#polling-requests
export const systemLogLifecycle = triggerGroup(spec, {
  key: 'system_log_lifecycle',
  name: 'Administrative Lifecycle',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const org = boundOrigin(ctx.config.domain, ctx.auth.domain);
      const client = new OktaClient({ ...ctx.auth, domain: org });
      let next: URL | undefined;
      if (ctx.input.state != null) {
        const saved = stateSchema.safeParse(ctx.input.state);
        if (!saved.success || saved.data.org !== org)
          throw oktaServiceError('Okta polling state does not match this organization.');
        next = continuation(saved.data.next, org);
      }
      const initial = new URLSearchParams({
        since: new Date().toISOString(),
        sortOrder: 'ASCENDING',
        filter: initialFilter,
        limit: '100'
      });
      const events = new Map<
        string,
        { payload: z.infer<typeof eventSchema>; idempotencyKey: string }
      >();
      const cursors = new Set<string>();
      for (let page = 0; page < 4; page++) {
        const previous = next?.searchParams.get('after');
        if (previous) cursors.add(previous);
        const result = await client.pollSystemLogs(
          next?.search.slice(1) ?? initial.toString()
        );
        const items = z.array(z.unknown()).max(1000).safeParse(result.items);
        if (!items.success)
          throw oktaServiceError('Okta returned an invalid System Log page.');
        next = continuation(result.nextUrl, org);
        const cursor = next.searchParams.get('after')!;
        // Even an empty polling page returns a next link to use on the next run.
        if (items.data.length === 0) break;
        if (cursors.has(cursor))
          throw oktaServiceError('Okta System Log pagination did not advance.');
        for (const raw of items.data) {
          const header = envelope.safeParse(raw);
          if (!header.success)
            throw oktaServiceError('Okta returned an invalid System Log event.');
          const type = eventType.safeParse(header.data.eventType);
          if (!type.success || header.data.outcome.result !== 'SUCCESS') continue;
          const entry = record.safeParse(raw);
          if (!entry.success)
            throw oktaServiceError('Okta returned an invalid lifecycle event.');
          const { uuid, published, target } = entry.data;
          const targetIds = (kind: string) => [
            ...new Set(target?.filter(item => item.type === kind).map(item => item.id))
          ];
          const key = eventKey(org, uuid);
          events.set(key, {
            idempotencyKey: key,
            payload: {
              org,
              eventId: uuid,
              eventType: type.data,
              published,
              userIds: targetIds('User'),
              groupIds: targetIds('UserGroup')
            }
          });
        }
      }
      return { events: [...events.values()], updatedState: { org, next: next!.href } };
    }
  })
  .routingMatchers(async ctx => [{ org: boundOrigin(ctx.config.domain, ctx.auth.domain) }])
  .build();

export const lifecycleTriggers = [
  { key: 'user_lifecycle_changed', name: 'User Lifecycle Changed', types: userType },
  { key: 'group_membership_changed', name: 'Group Membership Changed', types: membershipType }
].map(def =>
  SlateTrigger.create(spec, { key: def.key, name: def.name })
    .triggerGroup(systemLogLifecycle)
    .input(eventSchema)
    .output(output)
    .eventAttributes(['eventType', 'userIds', 'groupIds'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && def.types.safeParse(parsed.data.eventType).success;
    })
    .map(async ({ input: { org, ...data } }) => ({
      type: data.eventType,
      id: eventKey(org, data.eventId),
      output: data
    }))
    .build()
);
