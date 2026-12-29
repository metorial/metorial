import { randomBytes, randomUUID } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const id = z.string().min(1);
const segment = id.refine(part => part !== '.' && part !== '..' && !/[/\\]/.test(part));
const selection = z.object({
  owner: segment.describe(
    'Swagger Studio username or organization slug whose API versions you want to watch.'
  )
});
const target = z.object({ instance: z.url(), owner: segment, api: segment, version: segment });
const registration = target.extend({ hookId: id, secret: z.string().regex(/^[a-f0-9]{64}$/) });
const property = z.object({
  type: id,
  value: z.string().optional(),
  url: z.string().optional()
});
const listing = z.object({
  totalCount: z.number().int().nonnegative(),
  apis: z.array(z.object({ properties: z.array(property) }))
});
const hookSummary = z.object({ id, name: id.optional(), configType: id.optional() });
const hooks = z.object({ integrations: z.array(hookSummary) });
const cursor = z.object({
  page: z.number().int().min(0).max(9),
  index: z.number().int().nonnegative(),
  remaining: z.number().int().min(1).max(50)
});
const lifecycle = ['API_SAVED', 'API_PUBLISHED'];
const secretHeader = 'X-Callback-Secret';
const action = z.enum(['after_api_version_saved', 'after_api_version_published']);
const envelope = z.object({
  path: id,
  action: id,
  definition: z.record(z.string(), z.unknown())
});
const event = envelope.extend({
  action,
  owner: segment,
  api: segment,
  version: segment,
  deliveryId: id
});
const hookIdentity = z.object({
  id,
  name: id,
  configType: z.literal('WEBHOOK')
});
const hook = hookIdentity.extend({
  url: z.url(),
  enabled: z.literal(true),
  contentType: z.literal('application/json'),
  lifeCycleEvents: z.array(id),
  additionalHeaders: z.array(z.string()).optional()
});
const matchesVerifier = (headers: string[], secret: string) => {
  const values = headers.flatMap(header => {
    const colon = header.indexOf(':');
    if (colon === -1 || header.slice(0, colon).toLowerCase() !== secretHeader.toLowerCase())
      return [];
    return [header.slice(colon + 1).trim()];
  });
  return values.length === 1 && timingSafeStringEqual(secret, values[0]);
};
const identifier = (resource: z.infer<typeof target>) =>
  JSON.stringify([resource.instance, resource.owner, resource.api, resource.version]);
const instanceUrl = (baseUrl: string) => {
  const parsed = URL.canParse(baseUrl) ? new URL(baseUrl) : null;
  if (
    !parsed ||
    !['https:', 'http:'].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw createApiServiceError(
      'Enter a Swagger Studio Registry API base URL without credentials or query parameters.'
    );
  }
  return parsed.href.replace(/\/+$/, '');
};
const callList = async (client: Client, value: z.infer<typeof target>) =>
  parseWithServiceError(
    hooks,
    await client.getApiIntegrations(value.owner, value.api, value.version),
    'Swagger Studio returned an invalid integration list.'
  );

export const apiVersionEvents = triggerGroup(spec, {
  key: 'api_versions',
  name: 'API Version Events',
  eventSchema: event,
  selectionSchema: selection
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        const { owner } = parseWithServiceError(
          selection,
          ctx.input.selection,
          'Choose a Swagger Studio API owner or organization.'
        );
        const instance = instanceUrl(ctx.config.baseUrl);
        const position =
          ctx.input.pageToken === null
            ? { page: 0, index: 0, remaining: 50 }
            : parseWithServiceError(
                cursor,
                ctx.input.pageToken,
                'Invalid Swagger Studio discovery page token.'
              );
        const client = new Client({ token: ctx.auth.token, baseUrl: instance });
        const { apis, totalCount } = parseWithServiceError(
          listing,
          await client.searchApisAndDomains({
            owner,
            specType: 'API',
            state: 'ALL',
            sort: 'NAME',
            order: 'ASC',
            page: position.page,
            limit: 100
          }),
          'Swagger Studio returned an invalid catalog page.'
        );
        const candidates = new Map<string, z.infer<typeof target>>();
        for (const api of apis) {
          // The listing's `name` is the definition title. The API name used in
          // Registry API paths is in X-Name and in the definition URL.
          const apiName =
            api.properties.find(p => p.type === 'X-Name')?.value ??
            api.properties
              .find(p => p.type === 'Swagger')
              ?.url?.split('/')
              .at(-2);
          const versions =
            api.properties.find(p => p.type === 'X-Versions')?.value?.split(',') ??
            api.properties.filter(p => p.type === 'X-Version').map(p => p.value ?? '');
          for (const version of versions) {
            const candidate = target.safeParse({
              instance,
              owner,
              api: apiName,
              // X-Versions entries carry a `*` or `-` status marker; real version
              // names start with a letter or digit.
              version: version.replace(/^[*-]/, '')
            });
            if (!candidate.success) {
              throw createApiServiceError('Swagger Studio returned an invalid API version.');
            }
            candidates.set(identifier(candidate.data), candidate.data);
          }
        }
        const all = [...candidates.values()];
        const targets = [];
        let index = position.index;
        let remaining = position.remaining;
        for (
          ;
          index < all.length && remaining > 0 && index < position.index + 10;
          index++, remaining--
        ) {
          const item = all[index]!;
          try {
            await callList(client, item);
          } catch (error) {
            if ([403, 404].includes(getUpstreamErrorStatus(error) ?? 0)) continue;
            throw error;
          }
          targets.push({
            webhookTargetIdentifier: identifier(item),
            webhookTargetPayload: item,
            targetOwnership: 'multi_user' as const,
            name: `${item.owner}/${item.api} (${item.version})`,
            metadata: { owner: item.owner, api: item.api, version: item.version }
          });
        }
        const moreOnPage = index < all.length;
        const morePages = (position.page + 1) * 100 < totalCount;
        if ((moreOnPage || morePages) && (!remaining || (!moreOnPage && position.page >= 9))) {
          ctx.warn('swaggerhub_webhook_discovery_limit');
          return { targets, nextPageToken: null, isPartial: true };
        }
        const nextPageToken = moreOnPage
          ? { page: position.page, index, remaining }
          : morePages
            ? { page: position.page + 1, index: 0, remaining }
            : null;
        return { targets, nextPageToken };
      },
      webhookRegister: async ctx => {
        const saved = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Swagger Studio target.'
        );
        const selected = parseWithServiceError(
          selection,
          ctx.input.selection,
          'Choose a Swagger Studio owner.'
        );
        if (
          saved.owner !== selected.owner ||
          saved.instance !== instanceUrl(ctx.config.baseUrl) ||
          identifier(saved) !== ctx.input.webhookTargetIdentifier
        )
          throw createApiServiceError('The Swagger Studio webhook target does not match.');
        const url = URL.canParse(ctx.input.webhookUrl) ? new URL(ctx.input.webhookUrl) : null;
        if (!url || url.protocol !== 'https:' || url.username || url.password) {
          throw createApiServiceError(
            'Swagger Studio webhooks require a public HTTPS receive URL.'
          );
        }
        const client = new Client({ token: ctx.auth.token, baseUrl: saved.instance });
        const before = new Set(
          (await callList(client, saved)).integrations.map(item => item.id)
        );
        const secret = randomBytes(32).toString('hex');
        const name = `Callback ${randomUUID()}`;
        const isAttempt = (item: z.infer<typeof hookSummary>) =>
          item.name === name && item.configType === 'WEBHOOK' && !before.has(item.id);
        const verify = (value: unknown) => {
          const parsed = hook.safeParse(value);
          if (
            !parsed.success ||
            !isAttempt(parsed.data) ||
            parsed.data.url !== ctx.input.webhookUrl ||
            parsed.data.lifeCycleEvents.length !== lifecycle.length ||
            !lifecycle.every(item => parsed.data.lifeCycleEvents.includes(item)) ||
            (parsed.data.additionalHeaders !== undefined &&
              !matchesVerifier(parsed.data.additionalHeaders, secret))
          )
            throw createApiServiceError(
              'Swagger Studio returned an invalid webhook configuration.'
            );
          return parsed.data;
        };
        const raw = await client.createApiIntegration(saved.owner, saved.api, saved.version, {
          name,
          configType: 'WEBHOOK',
          url: ctx.input.webhookUrl,
          contentType: 'application/json',
          lifeCycleEvents: lifecycle,
          additionalHeaders: [`${secretHeader}: ${secret}`],
          enabled: true
        });
        try {
          const created = verify(raw);
          if (created.additionalHeaders === undefined) {
            const readback = verify(
              await client.getApiIntegration(saved.owner, saved.api, saved.version, created.id)
            );
            if (readback.id !== created.id)
              throw createApiServiceError('Swagger Studio returned a different webhook.');
          }
          return {
            webhookRegistrationIdentifier: created.id,
            webhookRegistrationPayload: { ...saved, hookId: created.id, secret }
          };
        } catch (error) {
          const returned = hookIdentity.safeParse(raw);
          // A malformed create response may not identify the new hook. The Registry
          // API enforces a unique integration name on this exact API version.
          const matches =
            returned.success && isAttempt(returned.data)
              ? [returned.data]
              : (await callList(client, saved)).integrations.filter(isAttempt);
          if (matches.length === 1) {
            await client.deleteApiIntegration(
              saved.owner,
              saved.api,
              saved.version,
              matches[0]!.id
            );
          } else {
            ctx.warn('swaggerhub_webhook_rollback_unconfirmed');
          }
          throw error;
        }
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Swagger Studio webhook.'
        );
        if (saved.instance !== instanceUrl(ctx.config.baseUrl)) {
          throw createApiServiceError(
            'The Swagger Studio webhook belongs to a different Registry API instance.'
          );
        }
        const client = new Client({ token: ctx.auth.token, baseUrl: saved.instance });
        try {
          await client.deleteApiIntegration(
            saved.owner,
            saved.api,
            saved.version,
            saved.hookId
          );
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
          if (
            (await callList(client, saved)).integrations.some(item => item.id === saved.hookId)
          )
            throw error;
        }
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn(`swaggerhub_webhook_${reason}`);
        return skipWebhook(`swaggerhub_webhook_${reason}`, { status, headers, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      if (!timingSafeStringEqual(saved.data.secret, request.headers.get(secretHeader))) {
        return skip('secret_invalid', 401);
      }
      if (
        request.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase() !==
        'application/json'
      ) {
        return skip('content_type_invalid', 415);
      }
      let raw: unknown;
      try {
        raw = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return skip('body_invalid', 400);
      }
      const parsed = envelope.safeParse(raw);
      if (!parsed.success) return skip('envelope_invalid', 400);
      const { owner, api, version } = saved.data;
      try {
        const path = parsed.data.path.split('/').map(decodeURIComponent);
        if (
          path.length !== 5 ||
          path[0] !== '' ||
          path[1] !== 'apis' ||
          path[2] !== owner ||
          path[3] !== api ||
          path[4] !== version
        )
          return skip('target_mismatch', 403);
      } catch {
        return skip('envelope_invalid', 400);
      }
      const supported = action.safeParse(parsed.data.action);
      if (!supported.success) return skip('event_unsupported', 200);
      // Automatic webhook delivery is routed by API-version subscription.
      // Swagger Studio documents no event ID; identical consecutive saves are distinct.
      return {
        events: [
          {
            payload: {
              ...parsed.data,
              action: supported.data,
              owner,
              api,
              version,
              deliveryId: randomUUID()
            },
            matchers: []
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => [])
  .build();

export const apiVersionTriggers = (
  [
    ['api_version_saved', 'API Version Saved', 'after_api_version_saved', 'api.version.saved'],
    [
      'api_version_published',
      'API Version Published',
      'after_api_version_published',
      'api.version.published'
    ]
  ] as const
).map(([key, name, action, type]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(apiVersionEvents)
    .input(event)
    .output(event)
    .eventAttributes(['owner', 'api', 'version'])
    .matches(payload => {
      const parsed = event.safeParse(payload);
      return parsed.success && parsed.data.action === action;
    })
    .map(async ({ input }) => ({ type, id: input.deliveryId, output: input }))
    .build()
);
