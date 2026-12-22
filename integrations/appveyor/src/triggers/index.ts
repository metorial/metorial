import {
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { AppVeyorClient } from '../lib/client';
import { spec } from '../spec';

const projectId = z.number().int().positive();
const config = z.object({
  projectId: projectId.describe('AppVeyor project ID from List Projects.'),
  secret: z
    .string()
    .regex(/^[A-Za-z0-9_-]{32,128}$/)
    .describe('Dedicated webhook bearer secret.')
});
const kind = z.enum(['build_success', 'build_failure']);
const data = z.object({
  projectId,
  projectName: z.string().optional(),
  buildId: z.number().int().positive(),
  buildNumber: z.number().int().optional(),
  buildVersion: z.string().optional(),
  status: z.string().min(1).optional(),
  repositoryName: z.string().nullish(),
  branch: z.string().nullish(),
  commitId: z.string().nullish(),
  started: z.string().nullish(),
  finished: z.string().nullish(),
  buildUrl: z.string().optional()
});
const event = data.extend({
  eventName: kind,
  status: z.string().min(1)
});
const envelope = z.object({
  eventName: z.string().min(1),
  eventData: z.object({ projectId }).passthrough()
});
const matcher = (id: number) => ({ projectId: id });
const eventId = (input: z.infer<typeof event>) =>
  `${input.projectId}:${input.buildId}:${input.eventName}`;

export const buildEvents = triggerGroup(spec, {
  key: 'build_events',
  name: 'Build Events',
  eventSchema: event
})
  .webhook({
    manualRegistration: {
      userConfigSchema: config,
      fullConfigSchema: config,
      setup: async ctx => ({
        webhookSetupDocument: [
          'Use an AppVeyor connection that can list the project. You also need permission to edit its build notifications.',
          'Enter the project ID and a new random bearer secret (32–128 URL-safe characters). Finish setup before enabling or testing this URL.',
          'Add the following to the project’s `appveyor.yml` (merge into any existing `notifications` list). Use AppVeyor’s Encrypt YAML feature to encrypt the complete `Bearer <secret>` header value.',
          [
            '```yaml',
            'notifications:',
            '  - provider: Webhook',
            `    url: ${JSON.stringify(ctx.input.webhookUrl)}`,
            '    method: POST',
            '    headers:',
            '      Authorization:',
            '        secure: <encrypted Bearer value>',
            '    on_build_success: true',
            '    on_build_failure: true',
            '    on_build_status_changed: false',
            '    body: >-',
            '      {"eventName":"{{#passed}}build_success{{/passed}}{{#failed}}build_failure{{/failed}}","eventData":{"projectId":{{projectId}},"projectName":"{{projectName}}","buildId":{{buildId}},"buildNumber":{{buildNumber}},"buildVersion":"{{buildVersion}}","status":"{{status}}","repositoryName":"{{repositoryName}}","branch":"{{branch}}","commitId":"{{commitId}}","buildUrl":"{{buildUrl}}"}}',
            '```'
          ].join('\n'),
          'Remove the notification from the project when you stop using it. See [AppVeyor build notifications](https://www.appveyor.com/docs/notifications/#webhooks).'
        ].join('\n\n'),
        partialWebhookRegistrationPayload: {}
      }),
      finish: async ctx => ({
        webhookRegistrationPayload: parseWithServiceError(
          config,
          {
            ...ctx.input.partialWebhookRegistrationPayload,
            ...ctx.input.userWebhookRegistrationPayload
          },
          'Enter an AppVeyor project ID and a dedicated URL-safe webhook bearer secret.'
        )
      })
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (code: string, status: number, body: string) => {
        const reason = `appveyor_webhook_${code}`;
        if (status >= 400) ctx.warn({ reason, message: body });
        else ctx.info({ reason, message: body });
        return skipWebhook(reason, {
          status,
          body,
          ...(status === 405 && { headers: { Allow: 'POST' } })
        });
      };
      const saved = config.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500, 'Invalid registration.');
      if (request.method !== 'POST') return skip('method_invalid', 405, 'POST required.');
      const header = request.headers.get('authorization');
      if (
        !header ||
        !/^Bearer [A-Za-z0-9_-]{32,128}$/.test(header) ||
        !timingSafeStringEqual(`Bearer ${saved.data.secret}`, header)
      )
        return skip('authorization_invalid', 401, 'Invalid webhook authorization.');
      let raw: unknown;
      try {
        raw = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return skip('body_invalid', 400, 'Invalid JSON body.');
      }
      const parsed = envelope.safeParse(raw);
      if (!parsed.success) return skip('payload_invalid', 400, 'Invalid AppVeyor event.');
      if (parsed.data.eventData.projectId !== saved.data.projectId)
        return skip('project_mismatch', 403, 'Wrong AppVeyor project.');
      const eventName = kind.safeParse(parsed.data.eventName);
      if (!eventName.success)
        return skip('event_unsupported', 200, 'Unsupported notification.');
      const fields = data.safeParse(parsed.data.eventData);
      if (!fields.success) return skip('payload_invalid', 400, 'Invalid AppVeyor build data.');
      const payload = {
        ...fields.data,
        eventName: eventName.data,
        status:
          fields.data.status ?? (eventName.data === 'build_success' ? 'Success' : 'Failed')
      };
      return {
        events: [
          { payload, idempotencyKey: eventId(payload), matchers: [matcher(payload.projectId)] }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx => {
    const projects = parseWithServiceError(
      z.array(z.object({ projectId })),
      await new AppVeyorClient(ctx.auth).listProjects(),
      'AppVeyor returned an invalid project list.'
    );
    return [...new Set(projects.map(project => project.projectId))].map(matcher);
  })
  .build();

const notification = (key: z.infer<typeof event>['eventName'], name: string, type: string) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(buildEvents)
    .input(event)
    .output(event)
    .eventAttributes(['projectId', 'buildId', 'branch', 'status'])
    .matches(payload => {
      const parsed = event.safeParse(payload);
      return parsed.success && parsed.data.eventName === key;
    })
    .map(async ctx => ({ type, id: eventId(ctx.input), output: ctx.input }))
    .build();

export const buildSuccess = notification(
  'build_success',
  'Build Succeeded',
  'build.succeeded'
);
export const buildFailure = notification('build_failure', 'Build Failed', 'build.failed');
