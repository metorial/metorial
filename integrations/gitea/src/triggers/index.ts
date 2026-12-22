import { createHash } from 'node:crypto';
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
const repositorySchema = z.looseObject({ id, full_name: z.string().min(1) });
const envelope = z.looseObject({ repository: repositorySchema });
const action = z.string().min(1);
const pushSchema = envelope.extend({
  ref: z.string().min(1),
  after: z.string(),
  commits: z.array(z.looseObject({}))
});
const issueSchema = envelope.extend({ action, number: id, issue: z.looseObject({ id }) });
const pullSchema = envelope.extend({
  action,
  number: id,
  pull_request: z.looseObject({ id })
});
const outputSchema = z.object({
  deliveryId,
  event: z.enum(hookEvents),
  repositoryId: id,
  repository: z.string().min(1),
  action: action.optional(),
  ref: z.string().optional(),
  number: id.optional(),
  payload: z.looseObject({})
});
const eventSchemas = { push: pushSchema, issues: issueSchema, pull_request: pullSchema };
const eventSchema = outputSchema
  .extend({
    eventId: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional()
  })
  .superRefine((output, ctx) => {
    const parsed = eventSchemas[output.event].safeParse(output.payload);
    if (!parsed.success) ctx.addIssue({ code: 'custom', message: 'Invalid Gitea event.' });
  });

export const repositoryEvents = triggerGroup(spec, {
  key: 'repository_events',
  name: 'Gitea Repository Events',
  description: 'Watch pushes, issues and pull requests in your Gitea repositories.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: ctx =>
        listTargets(ctx.auth, ctx.input.pageToken, entry => ctx.warn(entry)),
      webhookRegister: ctx => registerHook(ctx.auth, ctx.input),
      webhookUnregister: async ctx => {
        await unregisterHook(ctx.auth, ctx.input.webhookRegistrationPayload);
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (status: number, code: string, body: string) => {
        const reason = `gitea_webhook_${code}`;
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
      const signature = request.headers.get('x-gitea-signature');
      if (
        !signature ||
        !/^[a-f0-9]{64}$/.test(signature) ||
        !verifyHmacSignature({
          secret: saved.data.secret,
          payload: raw,
          signature,
          digest: 'hex'
        })
      )
        return skip(401, 'signature_invalid', 'Invalid Gitea signature.');
      const delivery = deliveryId.safeParse(request.headers.get('x-gitea-delivery'));
      const event =
        request.headers.get('x-gitea-event-type') ?? request.headers.get('x-gitea-event');
      if (!delivery.success || !event)
        return skip(400, 'headers_invalid', 'Invalid Gitea delivery headers.');
      const scope = request.headers.get('x-gitea-hook-installation-target-type');
      // Some older instances omit the scope header; the per-hook secret and repository ID still bind it.
      if (scope !== null && scope !== 'repository')
        return skip(403, 'scope_mismatch', 'The Gitea hook is not a repository hook.');
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip(400, 'json_invalid', 'Invalid webhook JSON.');
      }
      if (event !== 'push' && event !== 'issues' && event !== 'pull_request')
        return skip(200, 'event_unsupported', 'Unsupported Gitea event.');
      const identity = envelope.safeParse(body);
      if (!identity.success)
        return skip(400, 'repository_invalid', 'Invalid Gitea repository.');
      if (identity.data.repository.id !== saved.data.repositoryId)
        return skip(403, 'repository_mismatch', 'Gitea repository does not match.');
      const parsed = eventSchemas[event].safeParse(body);
      if (!parsed.success) return skip(400, 'payload_invalid', 'Invalid Gitea event payload.');
      // A redelivery creates a new task UUID but reuses the saved event payload.
      // https://github.com/go-gitea/gitea/blob/v1.25.0/models/webhook/hooktask.go
      const eventId = createHash('sha256').update(`${event}\0`).update(raw).digest('hex');
      const { action: change, ref, number } = parsed.data;
      // Older Gitea versions included the signing secret in the JSON body.
      const { secret: _secret, ...payload } = parsed.data;
      const fields =
        event === 'push'
          ? { ref: typeof ref === 'string' ? ref : undefined }
          : {
              action: typeof change === 'string' ? change : undefined,
              number: typeof number === 'number' ? number : undefined
            };
      return {
        events: [
          {
            // Automatic groups are routed by target subscriptions.
            matchers: [],
            idempotencyKey: eventId,
            payload: {
              ...fields,
              eventId,
              deliveryId: delivery.data,
              event,
              repositoryId: identity.data.repository.id,
              repository: identity.data.repository.full_name,
              payload
            }
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => []) // Automatic target subscriptions handle routing.
  .build();

const labels = { push: 'Push', issues: 'Issue', pull_request: 'Pull Request' };
export const repositoryTriggers = hookEvents.map(event =>
  SlateTrigger.create(spec, {
    key: event,
    name: labels[event],
    description: `Receive Gitea ${labels[event].toLowerCase()} activity.`
  })
    .triggerGroup(repositoryEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['repositoryId', 'action', 'ref', 'number'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.event === event;
    })
    .map(async ({ input: { eventId, ...output } }) => ({
      type: output.action ? `${event}.${output.action}` : event,
      id: eventId ?? output.deliveryId,
      output
    }))
    .build()
);
