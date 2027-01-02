import { SlateTrigger, skipWebhook, triggerGroup, verifyHmacSignature } from 'slates';
import { z } from 'zod';
import { LinearClient } from '../lib/client';
import { linearServiceError } from '../lib/errors';
import { spec } from '../spec';
import { listTargets, registerHook, registrationSchema, unregisterHook } from './registration';

const uuid = z.uuid();
const output = z.object({
  organizationId: uuid,
  teamId: uuid,
  issueId: uuid,
  issueIdentifier: z.string().optional(),
  title: z.string().optional(),
  stateId: uuid.nullish(),
  assigneeId: uuid.nullish(),
  commentId: uuid.optional(),
  commentBody: z.string().optional(),
  actorId: uuid.nullish(),
  createdAt: z.iso.datetime({ offset: true }),
  url: z.url(),
  previousValues: z.record(z.string(), z.unknown()).optional()
});
const event = output.extend({
  type: z.enum(['issue.created', 'issue.updated', 'issue.comment.created']),
  deliveryId: uuid
});
const identity = z.object({
  organizationId: uuid,
  webhookId: uuid,
  webhookTimestamp: z.number().int().positive(),
  type: z.string().min(1),
  action: z.string().min(1)
});
const envelope = z.object({
  data: z.unknown(),
  actor: z.object({ id: uuid }).nullish(),
  createdAt: output.shape.createdAt,
  url: output.shape.url,
  // Nullable in the webhook schema: https://github.com/linear/linear/blob/master/packages/sdk/src/schema.graphql
  updatedFrom: output.shape.previousValues.nullable()
});
const issue = z.object({
  id: uuid,
  teamId: uuid,
  identifier: z.string(),
  title: z.string(),
  stateId: uuid.nullish(),
  assigneeId: uuid.nullish()
});
const comment = z.object({ id: uuid, issueId: uuid.nullish(), body: z.string() });

export let linearEvents = triggerGroup(spec, {
  key: 'team_events',
  name: 'Team Issue Activity',
  description:
    'Receives issue creation, issue updates, and new issue comments for accessible Linear teams.',
  eventSchema: event
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.auth.actor === 'app') {
          throw linearServiceError(
            'Triggers need the admin scope, which Linear refuses for connections that act as the app. Connect with "OAuth" or an API key instead.'
          );
        }
        return listTargets(new LinearClient(ctx.auth.token), ctx.input.pageToken, message =>
          ctx.warn(message)
        );
      },
      webhookRegister: ctx => registerHook(new LinearClient(ctx.auth.token), ctx.input),
      webhookUnregister: ctx =>
        unregisterHook(new LinearClient(ctx.auth.token), ctx.input.webhookRegistrationPayload)
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `linear_webhook_${reason}`;
        ctx.warn({ reason: code, message: `Linear webhook ignored: ${reason}.` });
        return skipWebhook(code, { status, headers, body: '' });
      };
      const registration = registrationSchema.safeParse(webhookRegistrationPayload);
      if (!registration.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_not_allowed', 405, { Allow: 'POST' });
      const signature = request.headers.get('linear-signature');
      if (!signature || !/^[a-f0-9]{64}$/.test(signature))
        return skip('signature_invalid', 401);
      const raw = new Uint8Array(await request.arrayBuffer());
      const saved = registration.data;
      if (
        !verifyHmacSignature({ secret: saved.secret, payload: raw, signature, digest: 'hex' })
      ) {
        return skip('signature_invalid', 401);
      }
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('body_invalid', 400);
      }
      const identified = identity.safeParse(body);
      if (!identified.success) return skip('envelope_invalid', 400);
      const { webhookTimestamp, organizationId, webhookId, action, type } = identified.data;
      if (Math.abs(Date.now() - webhookTimestamp) > 60_000)
        return skip('timestamp_outside_window', 401);
      if (organizationId !== saved.organizationId || webhookId !== saved.webhookId)
        return skip('identity_mismatch', 403);
      const issueDelivery = type === 'Issue' && (action === 'create' || action === 'update');
      if (!issueDelivery && !(type === 'Comment' && action === 'create'))
        return skip('event_unsupported', 200);
      const deliveryId = uuid.safeParse(request.headers.get('linear-delivery'));
      if (!deliveryId.success) return skip('delivery_id_invalid', 400);
      const parsed = envelope.safeParse(body);
      if (!parsed.success) return skip('envelope_invalid', 400);
      const { data, actor, createdAt, url, updatedFrom } = parsed.data;
      const common = {
        organizationId,
        teamId: saved.teamId,
        actorId: actor?.id ?? null,
        deliveryId: deliveryId.data,
        createdAt,
        url,
        previousValues: updatedFrom ?? undefined
      };
      let payload: z.infer<typeof event>;
      if (issueDelivery) {
        const parsedIssue = issue.safeParse(data);
        if (!parsedIssue.success) return skip('issue_invalid', 400);
        if (parsedIssue.data.teamId !== saved.teamId) return skip('team_mismatch', 403);
        const { id, identifier, title, stateId, assigneeId } = parsedIssue.data;
        payload = {
          ...common,
          type: action === 'create' ? 'issue.created' : 'issue.updated',
          issueId: id,
          issueIdentifier: identifier,
          title,
          stateId,
          assigneeId
        };
      } else {
        const parsedComment = comment.safeParse(data);
        if (!parsedComment.success) return skip('comment_invalid', 400);
        if (!parsedComment.data.issueId) return skip('event_unsupported', 200);
        payload = {
          ...common,
          type: 'issue.comment.created',
          issueId: parsedComment.data.issueId,
          commentId: parsedComment.data.id,
          commentBody: parsedComment.data.body
        };
      }
      // Automatic webhook deliveries are scoped by the verified hook and team subscription.
      return {
        events: [{ payload, idempotencyKey: deliveryId.data, matchers: [] }],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => [])
  .build();

export const linearTriggers = (
  [
    [
      'issue_created',
      'Issue Created',
      'issue.created',
      'An issue was created in a watched Linear team.'
    ],
    [
      'issue_updated',
      'Issue Updated',
      'issue.updated',
      'An issue was updated in a watched Linear team.'
    ],
    [
      'issue_comment_created',
      'Issue Comment Created',
      'issue.comment.created',
      'A comment was added to an issue in a watched Linear team.'
    ]
  ] as const
).map(([key, name, type, description]) =>
  SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(linearEvents)
    .authMethods(['oauth', 'api_key'])
    .input(event)
    .output(output)
    .eventAttributes(['teamId', 'issueId', 'stateId', 'commentId'])
    .matches(payload => event.safeParse(payload).data?.type === type)
    .map(async ({ input: { deliveryId, type, ...output } }) => ({
      type,
      id: deliveryId,
      output
    }))
    .build()
);
