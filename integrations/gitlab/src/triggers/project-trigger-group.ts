import { SlateTrigger, skipWebhook, triggerGroup, verifyHmacSignature } from 'slates';
import { z } from 'zod';
import { spec } from '../spec';
import {
  listWebhookTargets,
  registerWebhook,
  registrationSchema,
  unregisterWebhook
} from './registration';

const id = z.int().positive();
const deliveryId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const project = z.object({ id, path_with_namespace: z.string().min(1) });
const envelope = z.object({ object_kind: z.string().min(1) });
const baseHook = envelope.extend({ project });
const state = z.string().min(1);
const issue = z.object({
  id,
  iid: id,
  title: z.string(),
  state,
  action: state,
  url: z.url()
});
const mergeRequest = issue.extend({
  source_branch: z.string(),
  target_branch: z.string(),
  source_project_id: id.nullish(),
  target_project_id: id
});
const pipeline = z.object({
  id,
  iid: id.optional(),
  status: state,
  ref: z.string(),
  sha: z.string(),
  url: z.url().optional()
});
const push = baseHook.extend({
  object_kind: z.literal('push'),
  project_id: id,
  ref: z.string(),
  before: z.string(),
  after: z.string(),
  checkout_sha: z.string().nullable(),
  total_commits_count: z.int().nonnegative(),
  commits: z.array(z.object({ id: z.string() }))
});
const issueHook = baseHook.extend({
  object_kind: z.literal('issue'),
  object_attributes: issue.extend({ confidential: z.boolean() })
});
const mergeRequestHook = baseHook.extend({
  object_kind: z.literal('merge_request'),
  object_attributes: mergeRequest
});
const pipelineHook = baseHook.extend({
  object_kind: z.literal('pipeline'),
  object_attributes: pipeline
});
const baseEvent = z.object({
  deliveryId,
  projectId: id,
  projectPath: z.string().min(1)
});
const pushEvent = baseEvent.extend({
  kind: z.literal('push'),
  ref: z.string(),
  beforeSha: z.string(),
  afterSha: z.string(),
  checkoutSha: z.string().nullable(),
  totalCommitCount: z.int().nonnegative(),
  commitIds: z.array(z.string())
});
const issueEvent = baseEvent.extend({
  kind: z.literal('issue'),
  issueId: id,
  issueNumber: id,
  title: z.string(),
  action: state,
  state,
  issueUrl: z.url()
});
const mergeRequestEvent = baseEvent.extend({
  kind: z.literal('merge_request'),
  mergeRequestId: id,
  mergeRequestNumber: id,
  title: z.string(),
  action: state,
  state,
  mergeRequestUrl: z.url(),
  sourceBranch: z.string(),
  targetBranch: z.string(),
  sourceProjectId: id.nullable(),
  targetProjectId: id
});
const pipelineEvent = baseEvent.extend({
  kind: z.literal('pipeline'),
  pipelineId: id,
  pipelineNumber: id.optional(),
  status: state,
  ref: z.string(),
  sha: z.string(),
  pipelineUrl: z.url().optional()
});
const eventSchema = z.discriminatedUnion('kind', [
  pushEvent,
  issueEvent,
  mergeRequestEvent,
  pipelineEvent
]);
const hookSchemas = z.discriminatedUnion('object_kind', [
  push,
  issueHook,
  mergeRequestHook,
  pipelineHook
]);
const eventHeaders = {
  push: 'Push Hook',
  issue: 'Issue Hook',
  merge_request: 'Merge Request Hook',
  pipeline: 'Pipeline Hook'
};

const originOf = (value: string | null) => {
  if (!value) return null;
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
};

export const projectEvents = triggerGroup(spec, {
  key: 'project_events',
  name: 'Project Events',
  description:
    'Receive push, non-confidential issue, merge request, and pipeline events from eligible GitLab projects.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: ctx =>
        listWebhookTargets(ctx.auth, ctx.input.pageToken, reason => ctx.warn(reason)),
      webhookRegister: ctx => registerWebhook(ctx.auth, ctx.input),
      webhookUnregister: ctx =>
        unregisterWebhook(ctx.auth, ctx.input.webhookRegistrationPayload)
    },
    process: async ctx => {
      const { request } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `gitlab_webhook_${reason}`;
        if (status >= 400) ctx.warn(code);
        else ctx.info(code);
        return skipWebhook(code, { status, headers });
      };
      const registration = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!registration.success) return skip('registration_invalid', 500);
      const saved = registration.data;
      if (request.method !== 'POST') return skip('method_not_allowed', 405, { Allow: 'POST' });

      const webhookId = deliveryId.safeParse(request.headers.get('webhook-id'));
      const timestamp = request.headers.get('webhook-timestamp');
      const signatures = (request.headers.get('webhook-signature') ?? '').split(/\s+/);
      if (
        !webhookId.success ||
        !timestamp ||
        !/^\d{1,12}$/.test(timestamp) ||
        !signatures.some(signature => /^v1,[A-Za-z0-9+/]{43}=$/.test(signature))
      ) {
        return skip('signature_invalid', 401);
      }

      // GitLab follows Standard Webhooks: tolerate five minutes of clock skew.
      if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300) {
        return skip('timestamp_outside_window', 401);
      }
      let raw: Uint8Array;
      try {
        raw = new Uint8Array(await request.arrayBuffer());
      } catch {
        return skip('body_unreadable', 400);
      }
      const signedData = Buffer.concat([Buffer.from(`${webhookId.data}.${timestamp}.`), raw]);
      const secret = Buffer.from(saved.signingToken.slice('whsec_'.length), 'base64');
      if (
        !signatures.some(
          signature =>
            /^v1,[A-Za-z0-9+/]{43}=$/.test(signature) &&
            verifyHmacSignature({
              secret,
              signature,
              payload: signedData,
              digest: 'base64',
              prefix: 'v1,'
            })
        )
      ) {
        return skip('signature_invalid', 401);
      }

      // The signed body carries the project identity. GitLab's webhook UUID is not
      // the numeric Hook ID returned at registration; the per-hook key binds the hook.
      const senderOrigin = saved.senderOrigin ?? originOf(saved.instanceUrl);
      if (originOf(request.headers.get('x-gitlab-instance')) !== senderOrigin) {
        return skip('instance_mismatch', 403);
      }
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('json_invalid', 400);
      }
      const parsed = envelope.safeParse(body);
      if (!parsed.success) return skip('envelope_invalid', 400);
      if (!Object.hasOwn(eventHeaders, parsed.data.object_kind))
        return skip('event_unsupported', 200);
      const hook = hookSchemas.safeParse(body);
      if (!hook.success) return skip('envelope_invalid', 400);

      const source = hook.data;
      if (request.headers.get('x-gitlab-event') !== eventHeaders[source.object_kind]) {
        return skip('event_header_mismatch', 400);
      }
      if (
        source.project.id !== saved.projectId ||
        (source.object_kind === 'push' && source.project_id !== saved.projectId)
      ) {
        return skip('project_mismatch', 403);
      }
      if (source.object_kind === 'issue' && source.object_attributes.confidential) {
        return skip('event_unsupported', 200);
      }
      const base = {
        deliveryId: webhookId.data,
        projectId: source.project.id,
        projectPath: source.project.path_with_namespace
      };
      let payload: z.infer<typeof eventSchema>;
      switch (source.object_kind) {
        case 'push':
          payload = {
            ...base,
            kind: 'push',
            ref: source.ref,
            beforeSha: source.before,
            afterSha: source.after,
            checkoutSha: source.checkout_sha,
            totalCommitCount: source.total_commits_count,
            commitIds: source.commits.map(commit => commit.id)
          };
          break;
        case 'issue': {
          const attrs = source.object_attributes;
          payload = {
            ...base,
            kind: 'issue',
            issueId: attrs.id,
            issueNumber: attrs.iid,
            title: attrs.title,
            action: attrs.action,
            state: attrs.state,
            issueUrl: attrs.url
          };
          break;
        }
        case 'merge_request': {
          const attrs = source.object_attributes;
          payload = {
            ...base,
            kind: 'merge_request',
            mergeRequestId: attrs.id,
            mergeRequestNumber: attrs.iid,
            title: attrs.title,
            action: attrs.action,
            state: attrs.state,
            mergeRequestUrl: attrs.url,
            sourceBranch: attrs.source_branch,
            targetBranch: attrs.target_branch,
            sourceProjectId: attrs.source_project_id ?? null,
            targetProjectId: attrs.target_project_id
          };
          break;
        }
        case 'pipeline': {
          const attrs = source.object_attributes;
          payload = {
            ...base,
            kind: 'pipeline',
            pipelineId: attrs.id,
            pipelineNumber: attrs.iid,
            status: attrs.status,
            ref: attrs.ref,
            sha: attrs.sha,
            pipelineUrl: attrs.url
          };
          break;
        }
      }
      // Automatic webhook targets route only to this project's subscriptions.
      return {
        events: [{ payload, idempotencyKey: webhookId.data, matchers: [] }],
        response: { status: 200 }
      };
    }
  })
  // Automatic webhook targets route through subscriptions, not connection matchers.
  .routingMatchers(async () => [])
  .build();

const trigger = <T extends z.ZodType<z.infer<typeof baseEvent>>>(
  key: string,
  name: string,
  description: string,
  type: string,
  schema: T
) =>
  SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(projectEvents)
    .input(schema)
    .output(schema)
    .eventAttributes(['projectId'])
    .matches(payload => schema.safeParse(payload).success)
    .map(async ctx => ({ type, id: ctx.input.deliveryId, output: ctx.input }))
    .build();

export const projectTriggers = [
  trigger(
    'project_push',
    'Project Push',
    'Reports branch pushes, including branch creation and deletion.',
    'project.push',
    pushEvent
  ),
  trigger(
    'issue_changed',
    'Issue Changed',
    'Reports activity on non-confidential project issues.',
    'issue.changed',
    issueEvent
  ),
  trigger(
    'merge_request_changed',
    'Merge Request Changed',
    'Reports activity on project merge requests.',
    'merge_request.changed',
    mergeRequestEvent
  ),
  trigger(
    'pipeline_status_changed',
    'Pipeline Status Changed',
    'Reports changes in project pipeline status.',
    'pipeline.status_changed',
    pipelineEvent
  )
];
