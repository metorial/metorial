import { randomBytes } from 'node:crypto';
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

const id = z.number().int().positive();
const target = z.object({ projectId: id });
const registration = target.extend({
  hookId: id,
  secret: z.string().regex(/^[0-9a-f]{64}$/),
  url: z.string().url()
});
const projectIdentity = z.object({ id, archived: z.union([z.literal(0), z.literal(1)]) });
const project = projectIdentity.extend({ pname: z.string() });
const catalogEntry = z.object({ eventId: id, typeCode: z.string(), eventCode: z.string() });
const hook = z.object({
  webhookId: id,
  projectId: id,
  url: z.string(),
  signature: z.string(),
  state: z.literal('enabled'),
  type: z.string(),
  events: z.array(catalogEntry)
});
const page = z.object({
  total: z.number().int().nonnegative(),
  list: z.array(z.object({ webhookId: id })).max(100)
});
const wireIssue = z.object({
  id,
  number: z.number().int().nonnegative(),
  summary: z.string(),
  project: z.object({ id }),
  status: z.object({ id, name: z.string() }).nullish(),
  updateTime: z.number().int().nonnegative().optional(),
  createTime: z.number().int().nonnegative().optional()
});
const wireEvent = z.object({ type: z.string(), date: z.number().int().nonnegative() });
const output = target.extend({
  issueId: id,
  issueNumber: z.number().int().nonnegative(),
  summary: z.string(),
  occurredAt: z.number().int().nonnegative(),
  statusId: id.nullable(),
  statusName: z.string().nullable()
});
const types = ['Issue.Create', 'Issue.Update'] as const;
const event = output.extend({ kind: z.enum(types), deliveryId: z.string() });
const key = (projectId: number) => `leiga:project:${projectId}`;
const ack = {
  status: 200,
  headers: { 'content-type': 'application/json' },
  body: '{"errcode":0}'
};
const skip = (reason: string, status: number, headers?: Record<string, string>) =>
  skipWebhook(`leiga_webhook_${reason}`, status === 200 ? ack : { status, headers });

async function checkProject(client: Client, projectId: number) {
  const found = parseWithServiceError(
    projectIdentity,
    (await client.getProject(projectId)).data,
    'Leiga returned an invalid project.'
  );
  if (found.id !== projectId) throw createApiServiceError('The Leiga project has changed.');
  return found;
}

export let issueEvents = triggerGroup(spec, {
  key: 'issues',
  name: 'Issue Events',
  eventSchema: event
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken != null)
          throw createApiServiceError('Invalid Leiga discovery token.');
        const client = new Client(ctx.auth);
        const result = await client.listProjects();
        const projects = parseWithServiceError(
          z.array(project),
          result.data,
          'Leiga returned an invalid project list.'
        );
        const eligible = [
          ...new Map(
            projects.filter(row => row.archived === 0).map(row => [row.id, row])
          ).values()
        ].sort((a, b) => a.id - b.id);
        if (eligible.length > 100) ctx.warn('leiga_webhook_project_discovery_limit');
        return {
          targets: eligible.slice(0, 100).map(row => ({
            webhookTargetIdentifier: key(row.id),
            webhookTargetPayload: { projectId: row.id },
            metadata: { projectId: row.id },
            name: row.pname,
            targetOwnership: 'multi_user' as const
          })),
          nextPageToken: null,
          isPartial: eligible.length > 100
        };
      },
      webhookRegister: async ctx => {
        const { projectId } = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Leiga webhook target.'
        );
        const client = new Client(ctx.auth);
        if (
          key(projectId) !== ctx.input.webhookTargetIdentifier ||
          (await checkProject(client, projectId)).archived !== 0
        ) {
          throw createApiServiceError('The Leiga project is not eligible for webhooks.');
        }
        const url = parseWithServiceError(
          z
            .string()
            .url()
            .refine(value => value.startsWith('https://')),
          ctx.input.webhookUrl,
          'Leiga requires an HTTPS callback URL.'
        );
        const serviceTypes = parseWithServiceError(
          z.array(z.object({ code: z.string(), name: z.string() })),
          (await client.listWebhookTypes(projectId)).data,
          'Leiga returned an invalid webhook type list.'
        );
        // The guide names the JSON service, while the API supplies its actual type code.
        const native = serviceTypes.filter(
          row =>
            ['leiga', 'leiga service'].includes(row.name.trim().toLowerCase()) ||
            row.code.toLowerCase() === 'leiga'
        );
        if (native.length !== 1)
          throw createApiServiceError(
            'Leiga does not advertise an unambiguous Leiga Service webhook for this project.'
          );
        const events = parseWithServiceError(
          z.array(catalogEntry),
          (await client.listWebhookEvents(projectId)).data,
          'Leiga returned an invalid webhook event list.'
        );
        const eventIds = ['create', 'update'].map(action => {
          const matches = events.filter(
            row =>
              row.typeCode.toLowerCase() === 'issue' && row.eventCode.toLowerCase() === action
          );
          if (matches.length !== 1)
            throw createApiServiceError(
              `Leiga does not advertise a unique Issue ${action} event for this project.`
            );
          return matches[0]!.eventId;
        });
        if (new Set(eventIds).size !== eventIds.length)
          throw createApiServiceError('Leiga returned duplicate issue event IDs.');
        const secret = randomBytes(32).toString('hex');
        let response: Awaited<ReturnType<Client['createWebhook']>>;
        try {
          response = await client.createWebhook({
            name: 'Issue Events',
            state: 'enabled',
            type: native[0]!.code,
            projectId,
            eventIds,
            url,
            signature: secret
          });
        } catch (error) {
          throw createApiServiceError(
            'Leiga could not create the issue webhook. Check project permissions.',
            {
              upstreamStatus: getUpstreamErrorStatus(error)
            }
          );
        }
        const hookId = parseWithServiceError(
          id,
          response.data?.webhookId,
          'Leiga did not return a webhook ID.'
        );
        const registered = hook.safeParse(response.data);
        if (
          !registered.success ||
          registered.data.projectId !== projectId ||
          registered.data.url !== url ||
          registered.data.type !== native[0]!.code ||
          !timingSafeStringEqual(secret, registered.data.signature) ||
          registered.data.events.length !== eventIds.length ||
          !eventIds.every(eventId =>
            registered.data.events.some(entry => entry.eventId === eventId)
          )
        ) {
          await client.deleteWebhook(hookId);
          throw createApiServiceError(
            'The Leiga webhook did not match the requested configuration.'
          );
        }
        return {
          webhookRegistrationIdentifier: String(hookId),
          webhookRegistrationPayload: { projectId, hookId, url, secret }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid Leiga registration.'
        );
        const client = new Client(ctx.auth);
        await checkProject(client, saved.projectId);
        try {
          const existing = parseWithServiceError(
            z.object({ webhookId: id, projectId: id, url: z.string() }),
            (await client.getWebhookDetail(saved.hookId)).data,
            'Leiga returned an invalid webhook.'
          );
          if (
            existing.webhookId !== saved.hookId ||
            existing.projectId !== saved.projectId ||
            existing.url !== saved.url
          ) {
            throw createApiServiceError('The Leiga webhook identity has changed.');
          }
          await client.deleteWebhook(saved.hookId);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
          let scanned = 0;
          for (let number = 1; number <= 10; number++) {
            const result = parseWithServiceError(
              page,
              (await client.listProjectWebhookPage(saved.projectId, number, 100)).data,
              'Leiga returned an invalid webhook list.'
            );
            if (result.list.some(row => row.webhookId === saved.hookId)) throw error;
            scanned += result.list.length;
            if (scanned >= result.total) return;
            if (result.list.length !== 100) throw error;
          }
          throw error;
        }
      }
    },
    process: async ctx => {
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      const request = ctx.input.request;
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      if (!timingSafeStringEqual(saved.data.secret, request.headers.get('x-leiga-token'))) {
        return skip('token_invalid', 401);
      }
      if (request.headers.get('x-leiga-webhook-id') !== String(saved.data.hookId)) {
        return skip('hook_mismatch', 403);
      }
      const kind = request.headers.get('x-leiga-event');
      const deliveryId = request.headers.get('x-leiga-id');
      const time = request.headers.get('x-leiga-ts');
      if (
        !kind ||
        !deliveryId ||
        deliveryId.length > 256 ||
        !time ||
        !/^\d{1,12}$/.test(time)
      ) {
        return skip('headers_invalid', 400);
      }
      let raw: unknown;
      try {
        raw = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return skip('json_invalid', 400);
      }
      if (kind === 'Webhook.Test') return { events: [], response: ack };
      const supported = z.enum(types).safeParse(kind);
      if (!supported.success) return skip('unsupported_event', 200);
      const parsed = wireEvent.extend({ data: z.object({ issue: wireIssue }) }).safeParse(raw);
      if (!parsed.success || parsed.data.type !== kind) return skip('envelope_invalid', 400);
      const issue = parsed.data.data.issue;
      if (issue.project.id !== saved.data.projectId) return skip('project_mismatch', 403);
      return {
        events: [
          {
            idempotencyKey: deliveryId,
            matchers: [],
            payload: {
              kind: supported.data,
              deliveryId,
              projectId: issue.project.id,
              issueId: issue.id,
              issueNumber: issue.number,
              summary: issue.summary,
              occurredAt: parsed.data.date,
              statusId: issue.status?.id ?? null,
              statusName: issue.status?.name ?? null
            }
          }
        ],
        response: ack
      };
    }
  })
  // Automatic registration routes through each verified project subscription.
  .routingMatchers(async () => [])
  .build();

export let issueTriggers = types.map((kind, index) =>
  SlateTrigger.create(
    spec,
    index === 0
      ? { key: 'issue_created', name: 'Issue Created' }
      : { key: 'issue_updated', name: 'Issue Updated' }
  )
    .triggerGroup(issueEvents)
    .input(event)
    .output(output)
    .eventAttributes(['projectId', 'issueId', 'statusId'])
    .matches(payload => {
      const parsed = event.safeParse(payload);
      return parsed.success && parsed.data.kind === kind;
    })
    .map(async ({ input }) => ({
      type: input.kind === 'Issue.Create' ? 'issue.created' : 'issue.updated',
      id: input.deliveryId,
      output: output.parse(input)
    }))
    .build()
);
