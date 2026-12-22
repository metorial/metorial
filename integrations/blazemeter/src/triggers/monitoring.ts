import {
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { RunscopeClient } from '../lib/runscope-client';
import { spec } from '../spec';
import { getMonitoringToken } from './connection';

const uuid = z.uuid();
const config = z.object({
  teamId: uuid.describe('API Monitoring team UUID from Get Current User.'),
  secret: z
    .string()
    .regex(/^[A-Za-z0-9_-]{32,128}$/)
    .describe('Dedicated webhook header secret.')
});
const bodySchema = z.object({
  team_id: uuid,
  test_id: uuid,
  test_run_id: uuid,
  result: z.string(),
  test_name: z.string(),
  started_at: z.number(),
  finished_at: z.number(),
  test_run_url: z.string(),
  environment_uuid: uuid.nullish(),
  environment_name: z.string().nullish(),
  bucket_key: z.string().nullish(),
  region: z.string().nullish()
});
const outcome = z.enum(['pass', 'fail']);
const event = z.object({
  teamId: uuid,
  testId: uuid,
  testRunId: uuid,
  result: outcome,
  testName: z.string(),
  startedAt: z.number(),
  finishedAt: z.number(),
  testRunUrl: z.string(),
  environmentId: uuid.nullish(),
  environmentName: z.string().nullish(),
  bucketKey: z.string().nullish(),
  region: z.string().nullish()
});
const matcher = (teamId: string) => ({ teamId: teamId.toLowerCase() });
const eventId = (payload: z.infer<typeof event>) => `${payload.teamId}:${payload.testRunId}`;

export const monitoringRuns = triggerGroup(spec, {
  key: 'monitoring_runs',
  name: 'API Monitoring Test Runs',
  eventSchema: event
})
  .webhook({
    manualRegistration: {
      userConfigSchema: config,
      fullConfigSchema: config,
      setup: async ctx => ({
        webhookSetupDocument: [
          'Use a BlazeMeter API Monitoring OAuth connection with access to the team. Ask BlazeMeter Support to enable Advanced webhooks for that team, if needed.',
          'Enter the team UUID and a new random secret (32–128 URL-safe characters). Finish setup before enabling or testing this URL.',
          `Under the team’s Connected Services, connect Advanced webhooks. Set the URL to \`${ctx.input.webhookUrl}\` and add a custom header \`X-BlazeMeter-Webhook-Secret\` with that secret.`,
          'Select how often to deliver notifications and enable the connected service in the test’s environment settings. Do not use the unsigned callback URL setting. Remove the connected service when you no longer want notifications.',
          '[BlazeMeter Advanced webhooks documentation](https://help.blazemeter.com/docs/guide/api-monitoring-advanced-webhooks.html)'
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
          'Enter the BlazeMeter Monitoring team UUID and a dedicated URL-safe webhook secret.'
        )
      })
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (code: string, status: number, body: string) => {
        const reason = `blazemeter_webhook_${code}`;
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
      const token = request.headers.get('x-blazemeter-webhook-secret');
      if (
        !token ||
        !/^[A-Za-z0-9_-]{32,128}$/.test(token) ||
        !timingSafeStringEqual(saved.data.secret, token)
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
      const parsed = bodySchema.safeParse(raw);
      if (!parsed.success)
        return skip('payload_invalid', 400, 'Invalid BlazeMeter Monitoring result.');
      const value = parsed.data;
      if (value.team_id.toLowerCase() !== saved.data.teamId.toLowerCase())
        return skip('team_mismatch', 403, 'Wrong BlazeMeter Monitoring team.');
      const result = outcome.safeParse(value.result);
      if (!result.success) return skip('event_unsupported', 200, 'Unsupported test outcome.');
      const payload = {
        teamId: value.team_id,
        testId: value.test_id,
        testRunId: value.test_run_id,
        result: result.data,
        testName: value.test_name,
        startedAt: value.started_at,
        finishedAt: value.finished_at,
        testRunUrl: value.test_run_url,
        environmentId: value.environment_uuid,
        environmentName: value.environment_name,
        bucketKey: value.bucket_key,
        region: value.region
      };
      return {
        events: [
          { payload, idempotencyKey: eventId(payload), matchers: [matcher(payload.teamId)] }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx => {
    const token = getMonitoringToken(ctx.auth);
    if (!token) return [];
    const account = parseWithServiceError(
      z.object({ uuid, teams: z.array(z.object({ uuid })).default([]) }),
      await new RunscopeClient({ token }).getAccount(),
      'BlazeMeter Monitoring returned an invalid account.'
    );
    const teams = new Set(account.teams.map(team => team.uuid.toLowerCase()));
    return [...teams].map(matcher);
  })
  .build();

export const monitoringRunCompleted = SlateTrigger.create(spec, {
  key: 'monitoring_run_completed',
  name: 'API Monitoring Test Run Completed'
})
  .authMethods(['runscope_oauth'])
  .triggerGroup(monitoringRuns)
  .input(event)
  .output(event)
  .eventAttributes(['teamId', 'testId', 'testRunId', 'result', 'environmentId'])
  .matches(payload => event.safeParse(payload).success)
  .map(async ctx => ({
    type: 'monitoring_run.completed',
    id: eventId(ctx.input),
    output: ctx.input
  }))
  .build();
