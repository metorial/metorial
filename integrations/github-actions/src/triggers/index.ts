import { SlateTrigger, skipWebhook, triggerGroup, verifyHmacSignature } from 'slates';
import { z } from 'zod';
import { spec } from '../spec';
import {
  hookEvents,
  listTargets,
  registerHook,
  registrationSchema,
  unregisterHook
} from './registration';

const id = z.number().int().positive();
const deliveryId = z.guid();
const repository = z.looseObject({ id, full_name: z.string().min(1) });
const envelope = z.looseObject({ action: z.string().min(1), repository });
const run = envelope.extend({
  workflow_run: z.looseObject({ id, status: z.string(), conclusion: z.string().nullable() })
});
const job = envelope.extend({
  workflow_job: z.looseObject({
    id,
    run_id: id,
    status: z.string(),
    conclusion: z.string().nullable()
  })
});
const outputSchema = z.object({
  deliveryId,
  event: z.enum(hookEvents),
  action: z.string().min(1),
  repositoryId: id,
  repository: z.string().min(1),
  runId: id,
  jobId: id.optional(),
  status: z.string(),
  conclusion: z.string().nullable(),
  payload: z.looseObject({})
});
const eventSchema = outputSchema.superRefine((output, ctx) => {
  const parsed =
    output.event === 'workflow_run'
      ? run.safeParse(output.payload)
      : job.safeParse(output.payload);
  if (!parsed.success)
    ctx.addIssue({ code: 'custom', message: 'Invalid GitHub Actions event.' });
});

export const workflowEvents = triggerGroup(spec, {
  key: 'workflow_events',
  name: 'GitHub Actions Workflow Events',
  description: 'Watch workflow runs and jobs in repositories you administer.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: ctx =>
        listTargets(ctx.auth.token, ctx.input.pageToken, entry => ctx.warn(entry)),
      webhookRegister: ctx => registerHook(ctx.auth.token, ctx.input),
      webhookUnregister: async ctx => {
        await unregisterHook(ctx.auth.token, ctx.input.webhookRegistrationPayload);
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (status: number, code: string, body: string) => {
        const reason = `github_actions_webhook_${code}`;
        if (status >= 400) ctx.warn({ reason, message: body });
        else ctx.info({ reason, message: body });
        return skipWebhook(reason, {
          status,
          body,
          ...(status === 405 && { headers: { Allow: 'POST' } })
        });
      };
      const saved = registrationSchema.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip(500, 'registration_invalid', 'Invalid registration.');
      if (request.method !== 'POST') return skip(405, 'method_not_allowed', 'POST required.');
      const raw = new Uint8Array(await request.arrayBuffer());
      const signature = request.headers.get('x-hub-signature-256');
      if (
        !signature ||
        !/^sha256=[a-f0-9]{64}$/.test(signature) ||
        !verifyHmacSignature({
          secret: saved.data.secret,
          payload: raw,
          signature,
          digest: 'hex',
          prefix: 'sha256='
        })
      )
        return skip(401, 'signature_invalid', 'Invalid GitHub signature.');
      const event = request.headers.get('x-github-event');
      const delivery = deliveryId.safeParse(request.headers.get('x-github-delivery'));
      if (!event || !delivery.success)
        return skip(400, 'headers_invalid', 'Invalid GitHub delivery headers.');
      if (
        request.headers.get('x-github-hook-id') !== String(saved.data.hookId) ||
        request.headers.get('x-github-hook-installation-target-id') !==
          String(saved.data.repositoryId) ||
        request.headers.get('x-github-hook-installation-target-type') !== 'repository'
      )
        return skip(403, 'hook_mismatch', 'GitHub hook or target does not match.');
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip(400, 'json_invalid', 'Invalid webhook JSON.');
      }
      if (event === 'ping') {
        const ping = z.object({ hook_id: z.literal(saved.data.hookId) }).safeParse(body);
        if (!ping.success) return skip(400, 'ping_invalid', 'Invalid GitHub ping.');
        return { events: [], response: { status: 200, body: '' } };
      }
      const identity = z.object({ repository: z.object({ id }) }).safeParse(body);
      if (!identity.success)
        return skip(400, 'repository_invalid', 'Invalid GitHub repository.');
      if (identity.data.repository.id !== saved.data.repositoryId)
        return skip(403, 'repository_mismatch', 'GitHub repository does not match.');
      if (event !== 'workflow_run' && event !== 'workflow_job')
        return skip(200, 'event_unsupported', 'Unsupported GitHub Actions event.');
      const parsed = (event === 'workflow_run' ? run : job).safeParse(body);
      if (!parsed.success)
        return skip(400, 'payload_invalid', 'Invalid GitHub Actions event payload.');
      const data = parsed.data;
      const jobData = job.safeParse(data);
      const runData = run.safeParse(data);
      const resource =
        event === 'workflow_run' && runData.success
          ? { runId: runData.data.workflow_run.id, value: runData.data.workflow_run }
          : event === 'workflow_job' && jobData.success
            ? {
                runId: jobData.data.workflow_job.run_id,
                jobId: jobData.data.workflow_job.id,
                value: jobData.data.workflow_job
              }
            : null;
      if (!resource)
        return skip(400, 'payload_invalid', 'Invalid GitHub Actions event resource.');
      return {
        events: [
          {
            // Automatic groups are routed by target subscriptions.
            matchers: [],
            idempotencyKey: delivery.data,
            payload: {
              deliveryId: delivery.data,
              event,
              action: data.action,
              repositoryId: data.repository.id,
              repository: data.repository.full_name,
              runId: resource.runId,
              jobId: resource.jobId,
              status: resource.value.status,
              conclusion: resource.value.conclusion,
              payload: data
            }
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => []) // Automatic target subscriptions handle routing.
  .build();

export const workflowTriggers = hookEvents.map(event =>
  SlateTrigger.create(spec, {
    key: event,
    name: event === 'workflow_run' ? 'Workflow Run' : 'Workflow Job',
    description:
      event === 'workflow_run'
        ? 'Receive changes to a workflow run.'
        : 'Receive changes to a workflow job.'
  })
    .triggerGroup(workflowEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['repositoryId', 'runId', 'jobId', 'action', 'conclusion'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.event === event;
    })
    .map(async ctx => ({
      type: `${event}.${ctx.input.action}`,
      id: ctx.input.deliveryId,
      output: ctx.input
    }))
    .build()
);
