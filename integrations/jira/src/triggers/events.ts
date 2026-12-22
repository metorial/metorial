import {
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from '@slates/provider';
import { z } from 'zod';
import { spec } from '../spec';
import {
  listTargets,
  registerHook,
  registrationSchema,
  unregisterHook,
  verifyIssueVisibility
} from './registration';

// Jira may delay secondary notifications and retry up to five times, with 5–15 minutes between attempts.
const REPLAY_WINDOW_MS = 3 * 60 * 60 * 1000;
const issueId = z.string().regex(/^[1-9]\d*$/);
const changes = z.array(
  z.object({
    field: z.string(),
    fromString: z.string().nullish(),
    toString: z.string().nullish()
  })
);
const output = z.object({
  cloudId: z.uuid(),
  issueId,
  issueKey: z.string(),
  issueUrl: z.url(),
  summary: z.string().optional(),
  projectId: z.string().optional(),
  projectKey: z.string().optional(),
  statusId: z.string().optional(),
  statusName: z.string().optional(),
  actorId: z.string().optional(),
  occurredAt: z.iso.datetime(),
  changes: changes.optional()
});
const event = output.extend({
  deliveryId: z.string(),
  origin: z.url(),
  type: z.enum(['issue.created', 'issue.updated'])
});
const envelope = z.object({
  webhookEvent: z.string(),
  timestamp: z.number().int().positive()
});
const delivery = z.object({
  issue: z.object({
    id: issueId,
    self: z.url(),
    key: z.string().min(1),
    fields: z
      .object({
        summary: z.string().optional(),
        project: z.object({ id: z.string(), key: z.string() }).optional(),
        status: z.object({ id: z.string(), name: z.string() }).nullish()
      })
      .optional()
  }),
  user: z.object({ accountId: z.string().optional() }).nullish(),
  changelog: z.object({ items: changes }).nullish()
});

export let jiraEvents = triggerGroup(spec, {
  key: 'issue_events',
  name: 'Jira Issue Activity',
  description:
    'Receives issue creation and updates on the connected Jira Cloud site using a Jira administrator’s classic API token.',
  eventSchema: event
})
  .webhook({
    autoRegistration: {
      webhookTargetList: ctx => listTargets(ctx.auth, ctx.input.pageToken),
      webhookRegister: ctx => registerHook(ctx.auth, ctx.input),
      webhookUnregister: ctx => unregisterHook(ctx.auth, ctx.input.webhookRegistrationPayload)
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `jira_webhook_${reason}`;
        ctx.warn({ reason: code, message: `Jira webhook ignored: ${reason}.` });
        return skipWebhook(code, { status, headers, body: '' });
      };
      const parsed = registrationSchema.safeParse(webhookRegistrationPayload);
      if (!parsed.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_not_allowed', 405, { Allow: 'POST' });
      const signature = request.headers.get('x-hub-signature');
      if (!signature || !/^sha256=[a-f0-9]{64}$/.test(signature))
        return skip('signature_invalid', 401);
      const raw = new Uint8Array(await request.arrayBuffer());
      const { cloudId, origin, secret } = parsed.data;
      if (
        !verifyHmacSignature({
          secret,
          signature,
          payload: raw,
          digest: 'hex',
          prefix: 'sha256='
        })
      ) {
        return skip('signature_invalid', 401);
      }
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('body_invalid', 400);
      }
      const base = envelope.safeParse(body);
      if (!base.success) return skip('envelope_invalid', 400);
      const { webhookEvent, timestamp } = base.data;
      if (Math.abs(Date.now() - timestamp) > REPLAY_WINDOW_MS)
        return skip('timestamp_outside_window', 401);
      if (webhookEvent !== 'jira:issue_created' && webhookEvent !== 'jira:issue_updated')
        return skip('event_unsupported', 200);
      const data = delivery.safeParse(body);
      if (!data.success) return skip('issue_invalid', 400);
      const { issue, user, changelog } = data.data;
      const self = new URL(issue.self);
      if (self.origin !== origin || self.username || self.password)
        return skip('site_mismatch', 403);
      const header = request.headers.get('x-atlassian-webhook-identifier');
      if (!header || !/^[A-Za-z0-9_-]{1,128}$/.test(header))
        return skip('delivery_id_invalid', 400);
      const deliveryId = `${cloudId}:${header}`;
      const payload: z.infer<typeof event> = {
        type: webhookEvent === 'jira:issue_created' ? 'issue.created' : 'issue.updated',
        deliveryId,
        cloudId,
        origin,
        issueId: issue.id,
        issueKey: issue.key,
        issueUrl: `${origin}/browse/${encodeURIComponent(issue.key)}`,
        summary: issue.fields?.summary,
        projectId: issue.fields?.project?.id,
        projectKey: issue.fields?.project?.key,
        statusId: issue.fields?.status?.id,
        statusName: issue.fields?.status?.name,
        actorId: user?.accountId,
        occurredAt: new Date(timestamp).toISOString(),
        changes: changelog?.items
      };
      // Automatic webhook routing is scoped by the signed registration.
      return {
        events: [{ payload, idempotencyKey: deliveryId, matchers: [] }],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => [])
  .build();

export const jiraTriggers = (
  [
    [
      'issue_created',
      'Issue Created',
      'issue.created',
      'A visible issue was created in Jira.'
    ],
    ['issue_updated', 'Issue Updated', 'issue.updated', 'A visible Jira issue was updated.']
  ] as const
).map(([key, name, type, description]) =>
  SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(jiraEvents)
    .input(event)
    .output(output)
    .eventAttributes(['issueId', 'issueKey', 'projectId', 'statusId'])
    .matches(payload => event.safeParse(payload).data?.type === type)
    .map(async ({ auth, input: { deliveryId, type, origin, ...output } }) => {
      // Global administrators do not automatically have Browse Projects or issue security access.
      await verifyIssueVisibility(auth, { cloudId: output.cloudId, origin }, output.issueId);
      return { type, id: deliveryId, output };
    })
    .build()
);
