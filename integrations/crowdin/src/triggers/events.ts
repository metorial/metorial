import { createHash, randomBytes } from 'node:crypto';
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
import { CrowdinClient } from '../lib/client';
import { organizationDomain } from '../lib/errors';
import { spec } from '../spec';

const projectFamilies = {
  file: [
    'file.added',
    'file.updated',
    'file.reverted',
    'file.deleted',
    'file.translated',
    'file.approved',
    'file.qa.finished'
  ],
  project: ['project.translated', 'project.approved', 'project.qa.finished', 'project.built'],
  translation: ['preTranslation.completed', 'translation.updated'],
  string: [
    'string.added',
    'string.updated',
    'string.deleted',
    'string.labelsAssigned',
    'string.labelsUnassigned'
  ],
  suggestion: [
    'suggestion.added',
    'suggestion.updated',
    'suggestion.deleted',
    'suggestion.approved',
    'suggestion.disapproved'
  ],
  string_comment: [
    'stringComment.created',
    'stringComment.updated',
    'stringComment.deleted',
    'stringComment.restored'
  ],
  task: ['task.added', 'task.statusChanged', 'task.updated', 'task.deleted']
} as const;
const accountFamilies = {
  project_lifecycle: ['project.created', 'project.deleted'],
  group: ['group.created', 'group.deleted']
} as const;
const resourceKeys: Record<string, string> = {
  stringComment: 'comment',
  suggestion: 'translation',
  translation: 'newTranslation',
  'project.built': 'build'
};
const pageSize = 100;
const maxPages = 10;
const id = z.number().int().positive();
const deliveryId = z.union([id, z.string().regex(/^[1-9]\d*$/)]);
const project = z.object({
  id,
  name: z.string().min(1),
  type: z.union([z.literal(0), z.literal(1)])
});
const target = z.object({
  domain: z.string().min(1),
  projectId: id.optional(),
  userId: id.optional()
});
const registration = target.extend({
  webhookId: id,
  secret: z.string().regex(/^[a-f0-9]{64}$/),
  events: z.array(z.string()).min(1)
});
const projectList = z.object({
  data: z.array(z.object({ data: project })),
  pagination: z.object({ offset: z.number().int(), limit: id })
});
const hookList = z.object({
  data: z.array(z.object({ data: z.object({ id }) })),
  pagination: z.object({ offset: z.number().int(), limit: id })
});
const hook = z.object({
  id,
  url: z.string(),
  projectId: id.optional(),
  events: z.array(z.string()),
  requestType: z.literal('POST'),
  isActive: z.literal(true),
  batchingEnabled: z.literal(false),
  contentType: z.literal('application/json'),
  headers: z.record(z.string(), z.string())
});
const entity = z.object({ id: z.union([id, z.string().min(1)]) }).passthrough();
const rawEvent = z.object({ event: z.string().min(1) }).passthrough();
const eventSchema = z.object({
  event: z.string(),
  id: z.string(),
  projectId: z.string().optional(),
  resourceId: z.string().optional(),
  data: rawEvent
});
const secretHeader = 'X-Crowdin-Webhook-Token';
const parse = <T extends z.ZodType>(schema: T, value: unknown, subject: string) =>
  parseWithServiceError(schema, value, `Invalid Crowdin ${subject}.`);
const key = (scope: z.infer<typeof target>) =>
  JSON.stringify([scope.domain, scope.projectId ?? null, scope.userId ?? null]);
const accountIdentity = async (client: CrowdinClient, domain: string) => {
  if (client.isEnterprise) return { domain };
  const { id: userId } = parse(
    z.object({ id }),
    await client.getAuthenticatedUser(),
    'account identity'
  );
  return { domain, userId };
};
const denied = (error: unknown) => [403, 404].includes(getUpstreamErrorStatus(error) ?? 0);
const rejected = (reason: string, status: number, headers?: Record<string, string>) =>
  skipWebhook(`crowdin_webhook_${reason}`, { status, headers, body: '' });
const projectIdentity = (record: z.infer<typeof rawEvent>) => {
  const direct = z.object({ project: z.object({ id: deliveryId }) }).safeParse(record);
  if (direct.success) return String(direct.data.project.id);
  for (const value of Object.values(record)) {
    const nested = z.object({ project: z.object({ id: deliveryId }) }).safeParse(value);
    if (nested.success) return String(nested.data.project.id);
  }
  return undefined;
};

const buildGroup = (scope: 'project' | 'account') =>
  triggerGroup(spec, {
    key: `${scope}_events`,
    name:
      scope === 'project'
        ? 'Crowdin project events'
        : 'Crowdin account and organization events',
    eventSchema
  })
    .webhook({
      autoRegistration: {
        webhookTargetList: async ctx => {
          const domain = organizationDomain(ctx.auth.organizationDomain) ?? 'crowdin.com';
          const client = new CrowdinClient(ctx.auth);
          if (scope === 'account') {
            if (ctx.input.pageToken !== null)
              throw createApiServiceError('Invalid Crowdin account page token.');
            try {
              await client.listAccountWebhooks({ limit: 1, offset: 0 });
              const identity = await accountIdentity(client, domain);
              return {
                targets: [
                  {
                    webhookTargetIdentifier: key(identity),
                    webhookTargetPayload: identity,
                    targetOwnership: client.isEnterprise ? 'multi_user' : 'single_user',
                    name: domain,
                    metadata: { domain }
                  }
                ],
                nextPageToken: null
              };
            } catch (error) {
              if (!denied(error)) throw error;
              return { targets: [], nextPageToken: null, isPartial: true };
            }
          }
          const token =
            ctx.input.pageToken === null
              ? { offset: 0, page: 0 }
              : parse(
                  z.object({
                    offset: z
                      .number()
                      .int()
                      .positive()
                      .max(pageSize * (maxPages - 1)),
                    page: z
                      .number()
                      .int()
                      .min(1)
                      .max(maxPages - 1)
                  }),
                  ctx.input.pageToken,
                  'project page token'
                );
          const response = parse(
            projectList,
            await client.listProjects({
              limit: pageSize,
              offset: token.offset,
              hasManagerAccess: 1
            }),
            'project list'
          );
          if (
            response.pagination.offset !== token.offset ||
            response.data.length > response.pagination.limit
          ) {
            throw createApiServiceError('Crowdin returned an unexpected project page.');
          }
          const targets = [
            ...new Map(response.data.map(({ data }) => [data.id, data])).values()
          ].map(row => {
            const identity = { domain, projectId: row.id };
            return {
              webhookTargetIdentifier: key(identity),
              webhookTargetPayload: identity,
              targetOwnership: 'multi_user' as const,
              name: row.name,
              metadata: { projectId: row.id }
            };
          });
          const more = response.data.length === response.pagination.limit;
          const capped = more && token.page + 1 >= maxPages;
          if (capped)
            ctx.warn({
              message: 'crowdin_project_discovery_budget: More Crowdin projects remain.'
            });
          return {
            targets,
            nextPageToken:
              more && !capped
                ? { offset: token.offset + response.pagination.limit, page: token.page + 1 }
                : null,
            isPartial: capped
          };
        },
        webhookRegister: async ctx => {
          const saved = parse(target, ctx.input.webhookTargetPayload, 'webhook target');
          const domain = organizationDomain(ctx.auth.organizationDomain) ?? 'crowdin.com';
          const client = new CrowdinClient(ctx.auth);
          const projectId = saved.projectId;
          if (
            saved.domain !== domain ||
            key(saved) !== ctx.input.webhookTargetIdentifier ||
            (scope === 'project') !== (projectId !== undefined)
          ) {
            throw createApiServiceError(
              'The Crowdin webhook target does not match the connected account or project.'
            );
          }
          let events: string[];
          if (projectId !== undefined) {
            const resolved = parse(
              project,
              await client.getProject(projectId),
              'project identity'
            );
            if (resolved.id !== projectId)
              throw createApiServiceError('The Crowdin project identity has changed.');
            events = Object.entries(projectFamilies).flatMap(([family, values]) =>
              family === 'file' && resolved.type !== 0 ? [] : [...values]
            );
          } else {
            if (key(await accountIdentity(client, domain)) !== key(saved)) {
              throw createApiServiceError(
                'The Crowdin webhook target belongs to a different account.'
              );
            }
            events = client.isEnterprise
              ? Object.values(accountFamilies).flat()
              : [...accountFamilies.project_lifecycle];
          }
          const url = parse(
            z.url({ protocol: /^https$/ }),
            ctx.input.webhookUrl,
            'HTTPS webhook URL'
          );
          const secret = randomBytes(32).toString('hex');
          const config = {
            name: 'Events delivery',
            url,
            events,
            requestType: 'POST',
            contentType: 'application/json',
            isActive: true,
            batchingEnabled: false,
            headers: { [secretHeader]: secret }
          };
          const result: unknown =
            projectId === undefined
              ? await client.createAccountWebhook(config)
              : await client.createWebhook(projectId, config);
          const complete = hook.safeParse(result);
          if (
            !complete.success ||
            complete.data.url !== url ||
            complete.data.projectId !== projectId ||
            complete.data.events.length !== events.length ||
            events.some(event => !complete.data?.events.includes(event)) ||
            !Object.entries(complete.data.headers).some(
              ([name, value]) =>
                name.toLowerCase() === secretHeader.toLowerCase() && value === secret
            )
          ) {
            const known = z.object({ id }).safeParse(result);
            if (known.success) {
              if (projectId === undefined) await client.deleteAccountWebhook(known.data.id);
              else await client.deleteWebhook(projectId, known.data.id);
            }
            throw createApiServiceError(
              'Crowdin did not confirm the requested webhook configuration.'
            );
          }
          return {
            webhookRegistrationIdentifier: String(complete.data.id),
            webhookRegistrationPayload: {
              ...saved,
              webhookId: complete.data.id,
              secret,
              events
            }
          };
        },
        webhookUnregister: async ctx => {
          const saved = parse(
            registration,
            ctx.input.webhookRegistrationPayload,
            'webhook registration'
          );
          const domain = organizationDomain(ctx.auth.organizationDomain) ?? 'crowdin.com';
          const client = new CrowdinClient(ctx.auth);
          const projectId = saved.projectId;
          if (
            domain !== saved.domain ||
            (scope === 'project') !== (projectId !== undefined) ||
            (projectId === undefined &&
              key(await accountIdentity(client, domain)) !== key(saved))
          ) {
            throw createApiServiceError(
              'The connected Crowdin account does not own this webhook.'
            );
          }
          try {
            if (projectId === undefined) await client.deleteAccountWebhook(saved.webhookId);
            else await client.deleteWebhook(projectId, saved.webhookId);
          } catch (error) {
            if (getUpstreamErrorStatus(error) !== 404) throw error;
            let offset = 0;
            for (let count = 0; count < maxPages; count++) {
              const params = { offset, limit: pageSize };
              const list = parse(
                hookList,
                projectId === undefined
                  ? await client.listAccountWebhooks(params)
                  : await client.listWebhooks(projectId, params),
                'webhook list'
              );
              if (
                list.pagination.offset !== offset ||
                list.data.some(row => row.data.id === saved.webhookId)
              )
                throw error;
              if (list.data.length < list.pagination.limit) return;
              offset += list.pagination.limit;
            }
            throw error;
          }
        }
      },
      process: async ctx => {
        const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
        if (!saved.success || (scope === 'project') !== (saved.data.projectId !== undefined))
          return rejected('registration_invalid', 500);
        const { request } = ctx.input;
        if (request.method !== 'POST')
          return rejected('method_invalid', 405, { Allow: 'POST' });
        const provided = request.headers.get(secretHeader);
        // API-created webhooks support custom HTTPS headers, not the Apps-only HMAC.
        if (
          !provided ||
          !/^[a-f0-9]{64}$/.test(provided) ||
          !timingSafeStringEqual(saved.data.secret, provided)
        ) {
          return rejected('token_invalid', 401);
        }
        const raw = Buffer.from(await request.arrayBuffer());
        let json: unknown;
        try {
          json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
        } catch {
          return rejected('json_invalid', 400);
        }
        // String events arrive wrapped in an `events` array:
        // https://support.crowdin.com/developer/webhooks/
        const batch = z.object({ events: z.array(z.unknown()).min(1) }).safeParse(json);
        const parsed = z.array(rawEvent).safeParse(batch.success ? batch.data.events : [json]);
        if (!parsed.success) return rejected('envelope_invalid', 400);
        const records = parsed.data.filter(data => saved.data.events.includes(data.event));
        if (!records.length) return rejected('event_unsupported', 200);
        const mismatched = records.some(data => {
          const explicitProject = projectIdentity(data);
          return (
            saved.data.projectId !== undefined &&
            explicitProject !== undefined &&
            explicitProject !== String(saved.data.projectId)
          );
        });
        if (mismatched) return rejected('project_mismatch', 403);
        return {
          events: records.map((data, index) => {
            const family = data.event.split('.')[0]!;
            const resourceKey = resourceKeys[data.event] ?? resourceKeys[family] ?? family;
            const resource = entity.safeParse(data[resourceKey]);
            const digest = createHash('sha256').update(raw);
            if (batch.success) digest.update(`:${index}`);
            const idempotencyKey = digest.digest('hex');
            return {
              payload: {
                event: data.event,
                id: idempotencyKey,
                projectId:
                  projectIdentity(data) ??
                  (saved.data.projectId && String(saved.data.projectId)),
                resourceId: resource.success ? String(resource.data.id) : undefined,
                data
              },
              idempotencyKey,
              matchers: []
            };
          }),
          response: { status: 200, body: '' }
        };
      }
    })
    // Automatic webhook delivery routes by the target subscription.
    .routingMatchers(async () => [])
    .build();

export const projectEvents = buildGroup('project');
export const accountEvents = buildGroup('account');
const output = eventSchema.omit({ id: true });

const trigger = (group: typeof projectEvents, family: string, events: readonly string[]) =>
  SlateTrigger.create(spec, {
    key: `${family}_events`,
    name: `${family.replaceAll('_', ' ').replace(/^./, c => c.toUpperCase())} events`
  })
    .triggerGroup(group)
    .input(eventSchema)
    .output(output)
    .eventAttributes(['event', 'projectId', 'resourceId'])
    .matches(candidate => {
      const parsed = eventSchema.safeParse(candidate);
      return (
        parsed.success &&
        parsed.data.event === parsed.data.data.event &&
        events.includes(parsed.data.event)
      );
    })
    .map(async ({ input: { id, ...output } }) => ({ id, type: output.event, output }))
    .build();
export const crowdinTriggers = [
  ...Object.entries(projectFamilies).map(([name, events]) =>
    trigger(projectEvents, name, events)
  ),
  ...Object.entries(accountFamilies).map(([name, events]) =>
    trigger(accountEvents, name, events)
  )
];
