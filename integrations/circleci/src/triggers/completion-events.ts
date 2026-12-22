import { SlateTrigger, skipWebhook, triggerGroup, verifyHmacSignature } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';
import {
  circleCiEventTypes,
  listTargets,
  register,
  registration,
  unregister
} from './registration';

const eventName = z.enum(circleCiEventTypes);
const uuid = z.uuid();
const timestamp = z.iso.datetime({ offset: true });
const envelope = z.looseObject({
  id: z.string().min(1),
  type: z.string().min(1),
  happened_at: timestamp,
  webhook: z.object({ id: uuid }),
  project: z.looseObject({ id: uuid }).optional(),
  organization: z.looseObject({ id: uuid }).optional()
});
const event = envelope.extend({
  type: eventName,
  project: z.looseObject({ id: uuid, name: z.string(), slug: z.string() }),
  organization: z.looseObject({ id: uuid }),
  workflow: z.looseObject({ id: uuid, name: z.string(), url: z.string() }).optional(),
  pipeline: z.looseObject({ id: uuid, number: z.number().int() })
});
const workflowEvent = event.extend({
  type: z.literal('workflow-completed'),
  workflow: event.shape.workflow.unwrap().extend({ status: z.string().min(1) })
});
const jobEvent = event.extend({
  type: z.literal('job-completed'),
  job: z.looseObject({
    id: uuid,
    name: z.string(),
    number: z.number().int(),
    status: z.string().min(1)
  })
});

export const completionEvents = triggerGroup(spec, {
  key: 'completion_events',
  name: 'Workflow and Job Events',
  description: 'Watch for CircleCI workflows and jobs reaching a terminal state.',
  eventSchema: event
})
  .webhook({
    autoRegistration: {
      webhookTargetList: ctx =>
        listTargets(new Client(ctx.auth), ctx.input.pageToken, () =>
          ctx.warn({
            message: 'CircleCI project discovery reached its page limit.',
            reason: 'circleci_discovery_limit'
          })
        ),
      webhookRegister: ctx =>
        register(new Client(ctx.auth), ctx.input, ({ attemptName, projectId }) =>
          ctx.warn({
            message: 'Could not confirm cleanup of the CircleCI webhook creation attempt.',
            reason: 'circleci_webhook_create_cleanup_unconfirmed',
            attemptName,
            projectId
          })
        ),
      webhookUnregister: ctx =>
        unregister(new Client(ctx.auth), ctx.input.webhookRegistrationPayload)
    },
    process: async ctx => {
      const { request } = ctx.input;
      const reject = (
        status: number,
        failure: string,
        body: string,
        headers?: Record<string, string>
      ) => {
        const reason = `circleci_webhook_${failure}`;
        const detail = { message: body || 'CircleCI event ignored.', reason, status };
        if (status >= 400) ctx.warn(detail);
        else ctx.info(detail);
        return skipWebhook(reason, { status, body, headers });
      };
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) {
        return reject(500, 'registration_invalid', 'Invalid webhook registration.');
      }
      if (request.method !== 'POST') {
        return reject(405, 'method_not_allowed', 'POST required.', { Allow: 'POST' });
      }

      const signatures = (request.headers.get('circleci-signature') ?? '')
        .split(',')
        .map(part => part.trim())
        .filter(part => part.startsWith('v1='));
      const signature = signatures[0];
      if (signatures.length !== 1 || !signature || !/^v1=[a-f0-9]{64}$/.test(signature)) {
        return reject(401, 'signature_invalid', 'Invalid CircleCI signature.');
      }
      const raw = new Uint8Array(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: saved.data.signingSecret,
          signature,
          payload: raw,
          digest: 'hex',
          prefix: 'v1='
        })
      ) {
        return reject(401, 'signature_invalid', 'Invalid CircleCI signature.');
      }
      // CircleCI signs only the body and specifies no timestamp window; retried payloads keep their event IDs.
      let json: unknown;
      try {
        json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return reject(400, 'json_invalid', 'Invalid webhook JSON.');
      }
      const body = envelope.safeParse(json);
      if (!body.success || body.data.type !== request.headers.get('circleci-event-type')) {
        return reject(400, 'envelope_invalid', 'Invalid CircleCI event envelope.');
      }
      if (
        body.data.webhook.id !== saved.data.hookId ||
        (body.data.project && body.data.project.id !== saved.data.projectId) ||
        (body.data.organization && body.data.organization.id !== saved.data.orgId)
      ) {
        return reject(403, 'identity_mismatch', 'CircleCI webhook identity mismatch.');
      }
      const response = { status: 200, body: '' };
      if (body.data.type === 'ping') return { events: [], response };

      const type = eventName.safeParse(body.data.type);
      if (!type.success) return reject(200, 'event_unsupported', '');
      const parsed = (type.data === 'job-completed' ? jobEvent : workflowEvent).safeParse(
        json
      );
      if (!parsed.success) {
        return reject(400, 'payload_invalid', 'Invalid CircleCI completion payload.');
      }
      return {
        // Automatic targets route through subscriptions; matchers are unused on this path.
        events: [{ payload: parsed.data, matchers: [], idempotencyKey: parsed.data.id }],
        response
      };
    }
  })
  .routingMatchers(async () => []) // Automatic targets route through subscriptions.
  .build();

const completion = z.object({
  eventId: z.string(),
  happenedAt: timestamp,
  organizationId: uuid,
  projectId: uuid,
  projectSlug: z.string(),
  projectName: z.string(),
  pipelineId: uuid,
  pipelineNumber: z.number().int(),
  status: z.string()
});
const workflowOutput = z.object({
  workflowId: uuid,
  workflowName: z.string(),
  workflowUrl: z.string()
});
const commonOutput = (input: z.infer<typeof event>, status: string) => ({
  eventId: input.id,
  happenedAt: input.happened_at,
  organizationId: input.organization.id,
  projectId: input.project.id,
  projectSlug: input.project.slug,
  projectName: input.project.name,
  pipelineId: input.pipeline.id,
  pipelineNumber: input.pipeline.number,
  status
});
const workflowFields = (workflow: NonNullable<z.infer<typeof event>['workflow']>) => ({
  workflowId: workflow.id,
  workflowName: workflow.name,
  workflowUrl: workflow.url
});

export const workflowCompleted = SlateTrigger.create(spec, {
  key: 'workflow_completed',
  name: 'Workflow Completed',
  description: 'A CircleCI workflow reached a terminal state.'
})
  .triggerGroup(completionEvents)
  .input(workflowEvent)
  .output(completion.extend(workflowOutput.shape))
  .eventAttributes(['organizationId', 'projectId', 'workflowId', 'pipelineId', 'status'])
  .matches(value => workflowEvent.safeParse(value).success)
  .map(async ({ input }) => ({
    type: 'workflow.completed',
    id: input.id,
    output: {
      ...commonOutput(input, input.workflow.status),
      ...workflowFields(input.workflow)
    }
  }))
  .build();

export const jobCompleted = SlateTrigger.create(spec, {
  key: 'job_completed',
  name: 'Job Completed',
  description: 'A CircleCI job reached a terminal state.'
})
  .triggerGroup(completionEvents)
  .input(jobEvent)
  .output(
    completion.extend(workflowOutput.partial().shape).extend({
      jobId: uuid,
      jobNumber: z.number().int(),
      jobName: z.string()
    })
  )
  .eventAttributes([
    'organizationId',
    'projectId',
    'workflowId',
    'pipelineId',
    'jobId',
    'status'
  ])
  .matches(value => jobEvent.safeParse(value).success)
  .map(async ({ input }) => ({
    type: 'job.completed',
    id: input.id,
    output: {
      ...commonOutput(input, input.job.status),
      ...(input.workflow && workflowFields(input.workflow)),
      jobId: input.job.id,
      jobNumber: input.job.number,
      jobName: input.job.name
    }
  }))
  .build();
