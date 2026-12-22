import { randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  type SlateWebhookTarget,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client, webhookReceiverTokenParam } from '../lib/client';
import { spec } from '../spec';

const id = z.number().int().positive();
const types = ['new_item', 'deploy'] as const;
const discoveryPageSize = 10;
const discoveryProbeLimit = 50;
const discoveryCursor = z.object({
  after: id,
  probed: z
    .number()
    .int()
    .min(discoveryPageSize)
    .max(discoveryProbeLimit - 1)
});
const target = z.object({ projectId: id });
const receipt = target.extend({
  ruleIds: z
    .array(id)
    .length(types.length)
    .refine(ids => new Set(ids).size === types.length),
  secret: z.string().regex(/^[a-f0-9]{64}$/)
});
const record = z.object({ id, project_id: id, environment: z.string().nullish() });
const item = z.object({
  event_name: z.literal('new_item'),
  data: z.object({
    url: z.url().optional(),
    item: record.extend({ title: z.string().nullish(), counter: id.nullish() })
  })
});
const deploy = z.object({
  event_name: z.literal('deploy'),
  data: z.object({
    deploy: record.extend({
      revision: z.string().nullish(),
      start_time: z.number().int().nullish(),
      finish_time: z.number().int().nullish()
    })
  })
});
const event = z.discriminatedUnion('event_name', [item, deploy]);
const base = z.object({
  event_name: z.string().min(1),
  data: z.record(z.string(), z.unknown())
});
const configuredRule = z.object({
  id,
  trigger: z.string(),
  status: z.literal('enabled'),
  config: z.object({ url: z.string(), format: z.literal('json') })
});
const eventId = (value: z.infer<typeof event>) => {
  const row = value.event_name === 'new_item' ? value.data.item : value.data.deploy;
  return `${row.project_id}:${value.event_name}:${row.id}`;
};
const lifecycleError = (message: string, upstreamStatus?: number) =>
  createApiServiceError(message, {
    reason: 'rollbar_webhook_registration_invalid',
    upstreamStatus
  });
const ensureProject = async (client: Client, projectId: number) => {
  const { result } = await client.getProject(projectId);
  if (result.id !== projectId)
    throw lifecycleError('The Rollbar project did not match the saved target.');
};

// https://docs.rollbar.com/docs/webhooks
// https://registry.terraform.io/providers/rollbar/rollbar/latest/docs/resources/notification
export const projectEvents = triggerGroup(spec, {
  key: 'project_events',
  name: 'Project Events',
  description: 'Watch Rollbar projects for new items and deployments.',
  eventSchema: event
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        const pageToken = ctx.input.pageToken;
        const cursor =
          pageToken === null
            ? null
            : (() => {
                try {
                  return discoveryCursor.parse(JSON.parse(pageToken));
                } catch {
                  throw lifecycleError('Invalid Rollbar project page token.');
                }
              })();
        if (ctx.auth.tokenType === 'project') return { targets: [], nextPageToken: null };
        const { result } = await new Client(ctx.auth).listProjects();
        const candidates = [
          ...new Map(
            result
              .filter(
                project =>
                  project.status !== 'disabled' &&
                  id.safeParse(project.id).success &&
                  project.id > (cursor?.after ?? 0)
              )
              .map(project => [project.id, project] as const)
          ).values()
        ].sort((a, b) => a.id - b.id);
        const page = candidates.slice(
          0,
          Math.min(discoveryPageSize, discoveryProbeLimit - (cursor?.probed ?? 0))
        );
        const targets: SlateWebhookTarget[] = [];
        for (const project of page) {
          try {
            // Listing webhook rules already requires project collaborator access.
            await new Client(ctx.auth, project.id).listNotificationRules('webhook');
          } catch (error) {
            const status = getUpstreamErrorStatus(error);
            if (status === 403 || status === 404) continue;
            throw error;
          }
          targets.push({
            webhookTargetIdentifier: String(project.id),
            webhookTargetPayload: { projectId: project.id },
            name: project.name,
            metadata: { projectId: project.id },
            targetOwnership: 'multi_user' as const
          });
        }
        const probed = (cursor?.probed ?? 0) + page.length;
        const hasMore = candidates.length > page.length;
        const isPartial = hasMore && probed >= discoveryProbeLimit;
        if (isPartial) ctx.warn('rollbar_project_discovery_limit');
        return {
          targets,
          nextPageToken:
            hasMore && !isPartial ? JSON.stringify({ after: page.at(-1)!.id, probed }) : null,
          ...(isPartial ? { isPartial: true } : {})
        };
      },
      webhookRegister: async ctx => {
        const { projectId } = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Rollbar webhook target.'
        );
        if (
          String(projectId) !== ctx.input.webhookTargetIdentifier ||
          ctx.auth.tokenType === 'project'
        )
          throw lifecycleError(
            'The Rollbar webhook target requires a matching account token.'
          );
        const url = z.url({ protocol: /^https$/ }).safeParse(ctx.input.webhookUrl);
        if (!url.success) throw lifecycleError('Rollbar webhooks require an HTTPS URL.');
        const receiver = new URL(url.data);
        if (
          receiver.username ||
          receiver.password ||
          receiver.hash ||
          receiver.searchParams.has(webhookReceiverTokenParam)
        )
          throw lifecycleError(
            'The Rollbar webhook URL must not contain credentials, a fragment or a receiver token.'
          );
        const client = new Client(ctx.auth, projectId);
        await ensureProject(client, projectId);
        const secret = randomBytes(32).toString('hex');
        receiver.searchParams.set(webhookReceiverTokenParam, secret);
        const ruleIds: number[] = [];
        try {
          for (const trigger of types) {
            const { result } = await client.createNotificationRule('webhook', {
              trigger,
              status: 'enabled',
              filters: [],
              config: { url: receiver.toString(), format: 'json' }
            });
            if (id.safeParse(result.id).success) ruleIds.push(result.id);
            const rule = configuredRule.safeParse(result);
            if (
              !rule.success ||
              rule.data.trigger !== trigger ||
              rule.data.config.url !== receiver.toString()
            )
              throw lifecycleError('Rollbar did not return the requested notification rule.');
          }
          if (new Set(ruleIds).size !== types.length)
            throw lifecycleError('Rollbar did not return distinct notification rules.');
        } catch (error) {
          // A timeout or invalid create response can hide the new rule's ID.
          // Recover only rules addressed to this attempt's unique, secret URL.
          const known = new Set(ruleIds);
          let inspected = true;
          try {
            const { result } = await client.listNotificationRules('webhook');
            for (const candidate of result) {
              const settings = z.object({ url: z.string() }).safeParse(candidate.config);
              if (
                settings.success &&
                settings.data.url === receiver.toString() &&
                id.safeParse(candidate.id).success
              )
                known.add(candidate.id);
            }
          } catch {
            inspected = false;
          }
          const removed = await Promise.allSettled(
            [...known].map(ruleId => client.deleteNotificationRule('webhook', ruleId))
          );
          if (!inspected || removed.some(result => result.status === 'rejected'))
            throw lifecycleError(
              'Rollbar webhook registration failed and removal of new rules could not be confirmed.'
            );
          // A Rollbar validation error can echo the URL containing the webhook token.
          throw lifecycleError(
            'Rollbar could not create the webhook rules. Check project permissions and enable the Webhook notification channel.',
            getUpstreamErrorStatus(error)
          );
        }
        return {
          webhookRegistrationIdentifier: ruleIds.join(':'),
          webhookRegistrationPayload: { projectId, ruleIds, secret }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          receipt,
          ctx.input.webhookRegistrationPayload,
          'Invalid Rollbar webhook registration.'
        );
        if (ctx.auth.tokenType === 'project')
          throw lifecycleError(
            'A Rollbar account token is required to remove project webhook rules.'
          );
        const client = new Client(ctx.auth, saved.projectId);
        await ensureProject(client, saved.projectId);
        for (const ruleId of saved.ruleIds) {
          try {
            await client.deleteNotificationRule('webhook', ruleId);
          } catch (error) {
            if (getUpstreamErrorStatus(error) !== 404) throw error;
            const { result } = await client.listNotificationRules('webhook');
            if (result.some(rule => rule.id === ruleId)) throw error;
          }
        }
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `rollbar_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, body: '', headers });
      };
      const saved = receipt.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('invalid_registration', 500);
      if (request.method !== 'POST')
        return reject('method_not_allowed', 405, { Allow: 'POST' });
      // Rollbar documents a token in the URL rather than a signature or replay timestamp.
      const tokens = new URL(request.url).searchParams.getAll(webhookReceiverTokenParam);
      if (
        tokens.length !== 1 ||
        !/^[a-f0-9]{64}$/.test(tokens[0] ?? '') ||
        !timingSafeStringEqual(tokens[0] ?? '', saved.data.secret)
      )
        return reject('token_invalid', 401);
      let raw: unknown;
      try {
        raw = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return reject('invalid_json', 400);
      }
      const envelope = base.safeParse(raw);
      if (!envelope.success) return reject('invalid_envelope', 400);
      if (envelope.data.event_name !== 'new_item' && envelope.data.event_name !== 'deploy')
        return reject('unsupported_event', 200);
      const parsed = event.safeParse(raw);
      if (!parsed.success) return reject('invalid_event', 400);
      const payload = parsed.data;
      const row = payload.event_name === 'new_item' ? payload.data.item : payload.data.deploy;
      if (row.project_id !== saved.data.projectId) return reject('project_mismatch', 403);
      // Automatic routing uses the verified registration's target subscription.
      return {
        events: [{ payload, idempotencyKey: eventId(payload), matchers: [] }],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => [])
  .build();

const commonOutput = z.object({ projectId: id, environment: z.string().nullable() });

export const itemCreated = SlateTrigger.create(spec, {
  key: 'item_created',
  name: 'Item Created',
  description: 'Runs when Rollbar sees a new item.'
})
  .triggerGroup(projectEvents)
  .authMethods(['account_access_token'])
  .input(item)
  .output(
    commonOutput.extend({
      itemId: id,
      counter: id.nullable(),
      title: z.string().nullable(),
      url: z.url().nullable()
    })
  )
  .eventAttributes(['projectId', 'itemId', 'environment'])
  .matches(value => item.safeParse(value).success)
  .map(async ({ input }) => ({
    type: 'item.created',
    id: eventId(input),
    output: {
      projectId: input.data.item.project_id,
      itemId: input.data.item.id,
      environment: input.data.item.environment ?? null,
      title: input.data.item.title ?? null,
      counter: input.data.item.counter ?? null,
      url: input.data.url ?? null
    }
  }))
  .build();

export const deployRecorded = SlateTrigger.create(spec, {
  key: 'deploy_recorded',
  name: 'Deploy Recorded',
  description: 'Runs when Rollbar sends a deploy notification.'
})
  .triggerGroup(projectEvents)
  .authMethods(['account_access_token'])
  .input(deploy)
  .output(
    commonOutput.extend({
      deployId: id,
      revision: z.string().nullable(),
      startedAt: z.number().int().nullable(),
      finishedAt: z.number().int().nullable()
    })
  )
  .eventAttributes(['projectId', 'deployId', 'environment'])
  .matches(value => deploy.safeParse(value).success)
  .map(async ({ input }) => ({
    type: 'deploy.recorded',
    id: eventId(input),
    output: {
      projectId: input.data.deploy.project_id,
      deployId: input.data.deploy.id,
      environment: input.data.deploy.environment ?? null,
      revision: input.data.deploy.revision ?? null,
      startedAt: input.data.deploy.start_time ?? null,
      finishedAt: input.data.deploy.finish_time ?? null
    }
  }))
  .build();
