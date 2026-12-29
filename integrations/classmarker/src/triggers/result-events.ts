import { createHash } from 'node:crypto';
import {
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { ClassMarkerClient } from '../lib/client';
import { spec } from '../spec';

const signatureHeader = 'x-classmarker-hmac-sha256';
const registrationSchema = z.object({
  secret: z.string().trim().min(1).max(1024).meta({
    title: 'Webhook secret phrase',
    description: 'Secret phrase generated for this ClassMarker webhook.'
  })
});
const id = z
  .union([z.number().int().positive(), z.string().regex(/^[1-9]\d*$/)])
  .transform(String);
const epoch = z.number().int().nonnegative();
const score = z.object({
  percentage: z.number(),
  points_scored: z.number(),
  points_available: z.number(),
  requires_grading: z.enum(['Yes', 'No']),
  time_started: epoch,
  time_finished: epoch,
  passed: z.boolean(),
  first: z.string().nullish(),
  last: z.string().nullish(),
  email: z.string().nullish()
});
const test = z.object({ test_id: id, test_name: z.string() });
const groupPayload = z.object({
  payload_type: z.literal('single_user_test_results_group'),
  payload_status: z.literal('live'),
  test,
  group: z.object({ group_id: id, group_name: z.string() }),
  result: score.extend({ user_id: id })
});
const linkPayload = z.object({
  payload_type: z.literal('single_user_test_results_link'),
  payload_status: z.literal('live'),
  test,
  link: z.object({ link_id: id, link_name: z.string() }),
  result: score.extend({
    link_result_id: id,
    cm_user_id: z.union([z.string(), z.number()]).transform(String).nullish()
  })
});
const envelope = z.object({
  payload_status: z.string().min(1),
  payload_type: z.string().optional()
});
const eventSchema = z.object({
  eventId: z.string(),
  resultId: z.string(),
  source: z.enum(['group', 'link']),
  sourceId: z.string(),
  sourceName: z.string(),
  testId: z.string(),
  testName: z.string(),
  userId: z.string().nullable(),
  firstName: z.string().nullable(),
  lastName: z.string().nullable(),
  email: z.string().nullable(),
  startedAt: epoch,
  finishedAt: epoch,
  percentage: z.number(),
  pointsEarned: z.number(),
  pointsAvailable: z.number(),
  requiresGrading: z.boolean(),
  passed: z.boolean()
});
const assignments = z.array(z.object({ test: z.object({ test_id: id }) })).default([]);
const inventorySchema = z.object({
  groups: z.array(
    z.object({ group: z.object({ group_id: id, assigned_tests: assignments }) })
  ),
  links: z.array(z.object({ link: z.object({ link_id: id, assigned_tests: assignments }) }))
});
const matcher = (source: 'group' | 'link', sourceId: string, testId: string) => ({
  source,
  sourceId,
  testId
});

export const resultEvents = triggerGroup(spec, {
  key: 'exam_result_events',
  name: 'Exam Result Events',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registrationSchema,
      fullConfigSchema: registrationSchema,
      setup: async ctx => ({
        webhookSetupDocument: [
          'Use a ClassMarker API key with access to the groups and links you want to monitor.',
          'In **My Account → Webhooks / API Keys → Webhooks**, create a dedicated webhook with a temporary HTTPS URL you control. Leave **Verify on Save** unchecked and do not assign it to any exams yet.',
          'Copy its generated secret phrase here and finish setup **before saving or testing** the final callback URL.',
          `Edit the ClassMarker webhook to use \`${ctx.input.webhookUrl}\`, check **Verify on Save**, and save. Then select the webhook in each intended group or link assignment.`
        ].join('\n\n'),
        partialWebhookRegistrationPayload: {}
      }),
      finish: async ctx => ({
        webhookRegistrationPayload: parseWithServiceError(
          registrationSchema,
          ctx.input.userWebhookRegistrationPayload,
          'Enter the secret phrase for the ClassMarker webhook.'
        )
      })
    },
    process: async ctx => {
      const { request } = ctx.input;
      const skip = (
        reason: string,
        status: number,
        body: string,
        headers?: Record<string, string>
      ) => {
        const code = `classmarker_webhook_${reason}`;
        ctx.warn({ message: body, data: { reason: code } });
        return skipWebhook(code, { status, body, headers });
      };
      const saved = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success)
        return skip('registration_invalid', 500, 'Invalid ClassMarker webhook registration.');
      if (request.method !== 'POST')
        return skip('method_invalid', 405, 'Use POST.', { Allow: 'POST' });
      // The header can arrive comma-joined ("sig=,sig="); ClassMarker's Ruby and Python
      // samples verify the first value.
      // https://www.classmarker.com/online-testing/docs/webhook-code/
      // https://github.com/classmarker/retrieve-quiz-results-webhooks-python
      const signature = request.headers.get(signatureHeader)?.split(',')[0]?.trim();
      if (!signature)
        return skip('signature_missing', 401, 'Missing ClassMarker webhook signature.');
      if (!/^[A-Za-z0-9+/]{43}=$/.test(signature))
        return skip('signature_malformed', 401, 'Malformed ClassMarker webhook signature.');
      const raw = new Uint8Array(await request.arrayBuffer());
      // The secret belongs to this provider webhook. The documented signed
      // envelope has no hook/account ID or delivery timestamp; completion
      // timestamps are not delivery times and can be old on manual regrades.
      if (
        !verifyHmacSignature({
          secret: saved.data.secret,
          payload: raw,
          signature,
          digest: 'base64'
        })
      ) {
        return skip('signature_invalid', 401, 'Invalid ClassMarker webhook signature.');
      }
      let payload: unknown;
      try {
        payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('body_invalid', 400, 'Invalid ClassMarker webhook JSON.');
      }
      const summary = envelope.safeParse(payload);
      if (!summary.success)
        return skip('payload_invalid', 400, 'Invalid ClassMarker webhook envelope.');
      if (summary.data.payload_status === 'verify')
        return { events: [], response: { status: 200, body: '' } };
      if (summary.data.payload_status !== 'live' || !summary.data.payload_type)
        return skip('payload_invalid', 400, 'Invalid ClassMarker result envelope.');
      const group =
        summary.data.payload_type === 'single_user_test_results_group'
          ? groupPayload.safeParse(payload)
          : null;
      const link =
        summary.data.payload_type === 'single_user_test_results_link'
          ? linkPayload.safeParse(payload)
          : null;
      if (!group && !link)
        return skip('type_unsupported', 200, 'Unsupported ClassMarker result type.');
      if (group?.success === false || link?.success === false)
        return skip('payload_invalid', 400, 'Invalid ClassMarker result.');
      const report = group?.data ?? link?.data;
      if (!report) return skip('payload_invalid', 400, 'Invalid ClassMarker result.');
      const assignment =
        'group' in report
          ? {
              source: 'group' as const,
              sourceId: report.group.group_id,
              sourceName: report.group.group_name,
              resultId: JSON.stringify([
                report.group.group_id,
                report.test.test_id,
                report.result.user_id,
                report.result.time_started
              ]),
              userId: report.result.user_id
            }
          : {
              source: 'link' as const,
              sourceId: report.link.link_id,
              sourceName: report.link.link_name,
              resultId: report.result.link_result_id,
              userId: report.result.cm_user_id ?? null
            };
      const eventId = `${assignment.source}:${assignment.resultId}:${createHash('sha256').update(raw).digest('hex')}`;
      const event = {
        ...assignment,
        eventId,
        firstName: report.result.first ?? null,
        lastName: report.result.last ?? null,
        email: report.result.email ?? null,
        testId: report.test.test_id,
        testName: report.test.test_name,
        startedAt: report.result.time_started,
        finishedAt: report.result.time_finished,
        percentage: report.result.percentage,
        pointsEarned: report.result.points_scored,
        pointsAvailable: report.result.points_available,
        requiresGrading: report.result.requires_grading === 'Yes',
        passed: report.result.passed
      };
      return {
        events: [
          {
            payload: event,
            matchers: [matcher(event.source, event.sourceId, event.testId)],
            idempotencyKey: eventId
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx => {
    const inventory = parseWithServiceError(
      inventorySchema,
      await new ClassMarkerClient(ctx.auth).getGroupsLinksTests(),
      'ClassMarker returned an invalid group and link assignment list.'
    );
    const matchers = new Map<string, ReturnType<typeof matcher>>();
    for (const { group } of inventory.groups) {
      for (const { test } of group.assigned_tests) {
        const value = matcher('group', group.group_id, test.test_id);
        matchers.set(JSON.stringify(value), value);
      }
    }
    for (const { link } of inventory.links) {
      for (const { test } of link.assigned_tests) {
        const value = matcher('link', link.link_id, test.test_id);
        matchers.set(JSON.stringify(value), value);
      }
    }
    return [...matchers.values()];
  })
  .build();

export const resultTriggers = (['group', 'link'] as const).map(source =>
  SlateTrigger.create(spec, {
    key: `${source}_exam_result_received`,
    name: source === 'group' ? 'Group Exam Result Received' : 'Link Exam Result Received',
    description: `Receive a posted or manually resent result for an exam taken through a ClassMarker ${source}.`
  })
    .triggerGroup(resultEvents)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['sourceId', 'testId', 'passed'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.source === source;
    })
    .map(async ctx => ({
      type: `exam.${source}_result_received`,
      id: ctx.input.eventId,
      output: ctx.input
    }))
    .build()
);
