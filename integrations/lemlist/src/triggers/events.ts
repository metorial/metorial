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

const emailTypes = ['emailsSent', 'emailsReplied', 'emailsBounced'] as const;
const leadTypes = ['leadAdded', 'leadLaunched', 'leadEnded'] as const;
const eventTypes = {
  emailsSent: 'email.sent',
  emailsReplied: 'email.replied',
  emailsBounced: 'email.bounced',
  leadAdded: 'lead.added',
  leadLaunched: 'lead.launched',
  leadEnded: 'lead.ended'
} as const;

const id = z.string().min(1);
const teamId = z.string().regex(/^tea_[A-Za-z0-9]+$/);
const hookId = z.string().regex(/^hoo_[A-Za-z0-9]+$/);
const target = z.object({ teamId });
const registration = target.extend({
  hookId,
  secret: z.string().regex(/^[a-f0-9]{64}$/)
});
const hook = z.object({
  _id: hookId,
  targetUrl: z.string(),
  type: z.nullish(z.string()),
  campaignId: z.nullish(z.string()),
  campaignHidden: z.boolean().optional(),
  isFirst: z.nullish(z.boolean()),
  zapId: z.number().nullish(),
  teamId: teamId.optional(),
  disabled: z.boolean().optional()
});
const deliveryEnvelope = z.object({ teamId, type: id, secret: id }).passthrough();
const recipient = z.object({ address: z.string(), name: z.string() });
const delivery = z.object({
  _id: id,
  teamId,
  createdAt: z.string().datetime({ offset: true }),
  campaignId: id.nullish(),
  campaignName: z.string().nullish(),
  leadId: id.nullish(),
  contactId: id.nullish(),
  sequenceId: id.nullish(),
  stepId: id.nullish()
});
const emailEvent = delivery.extend({
  type: z.enum(emailTypes),
  subject: z.string().nullish(),
  to: z.array(recipient).optional(),
  cc: z.array(recipient).optional(),
  bcc: z.array(recipient).optional(),
  isThirdPartyReply: z.boolean().optional()
});
const leadEvent = delivery.extend({
  type: z.enum(leadTypes),
  campaignId: id,
  leadId: id,
  state: z.string().optional()
});
const eventSchema = z.union([emailEvent, leadEvent]);

const identifier = (value: z.infer<typeof target>) => value.teamId;
const readTeam = async (client: Client) => {
  const result = await client.getTeam();
  return parseWithServiceError(
    z.object({ _id: teamId, name: z.string().optional() }),
    result,
    'Lemlist returned an invalid team.'
  );
};
const requireTeam = async (client: Client, value: z.infer<typeof target>) => {
  if ((await readTeam(client))._id !== value.teamId)
    throw createApiServiceError('The Lemlist credential belongs to a different team.');
};
const readHooks = async (client: Client) =>
  parseWithServiceError(
    z.array(z.object({ _id: hookId }).passthrough()),
    await client.listWebhooks(),
    'Lemlist returned an invalid webhook list.'
  );
const removeHook = async (client: Client, id: string) => {
  try {
    await client.deleteWebhook(id);
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;
    const hooks = await readHooks(client);
    if (hooks.some(hook => hook._id === id)) throw error;
  }
};
const hasTeamScope = (item: z.infer<typeof hook>, team: string) =>
  (item.teamId === undefined || item.teamId === team) &&
  item.type == null &&
  item.campaignId == null &&
  item.campaignHidden !== true &&
  item.isFirst !== true &&
  item.zapId == null;
const rollbackCreate = async (client: Client, team: string, ownedUrl: string) => {
  // GET /hooks is team-scoped, but omits campaignId for hidden campaigns.
  await requireTeam(client, { teamId: team });
  const candidates = (await readHooks(client)).filter(item => item.targetUrl === ownedUrl);
  if (candidates.length !== 1) return;
  const candidate = hook.safeParse(candidates[0]);
  if (candidate.success && hasTeamScope(candidate.data, team))
    await removeHook(client, candidate.data._id);
};

export const activityEvents = triggerGroup(spec, {
  key: 'activity_events',
  name: 'Lead and Email Events',
  description: 'Watch for lead lifecycle changes and email deliveries, replies, and bounces.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw createApiServiceError(
            'Lemlist webhook discovery does not accept a page token.'
          );
        try {
          const team = await readTeam(new Client({ token: ctx.auth.token }));
          const payload = { teamId: team._id };
          return {
            targets: [
              {
                webhookTargetIdentifier: identifier(payload),
                webhookTargetPayload: payload,
                name: team.name || 'Lemlist Team',
                metadata: payload,
                // Team discovery does not prove that this API key has Edit integrations.
                targetOwnership: 'single_user'
              }
            ],
            nextPageToken: null
          };
        } catch (error) {
          if (![403, 404].includes(getUpstreamErrorStatus(error) ?? 0)) throw error;
          return { targets: [], nextPageToken: null, isPartial: true };
        }
      },
      webhookRegister: async ctx => {
        const { webhookUrl, webhookTargetIdentifier } = ctx.input;
        const payload = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Lemlist webhook target.'
        );
        if (webhookTargetIdentifier !== identifier(payload))
          throw createApiServiceError('The Lemlist webhook target changed.');
        if (
          !z.string().url().safeParse(webhookUrl).success ||
          !webhookUrl.startsWith('https://')
        )
          throw createApiServiceError('Lemlist requires an HTTPS webhook URL.');
        const client = new Client({ token: ctx.auth.token });
        await requireTeam(client, payload);
        const secret = randomBytes(32).toString('hex');
        // The secret is write-only. An independent, per-attempt URL marker proves
        // ownership during recovery without confusing this hook with another registration.
        const url = new URL(webhookUrl);
        url.searchParams.append('registration', randomBytes(16).toString('hex'));
        const ownedUrl = url.toString();
        // A URL is unique across webhook types; an unfiltered team hook delivers every type.
        let created: unknown;
        try {
          created = await client.createWebhook(ownedUrl, secret);
        } catch (error) {
          const status = getUpstreamErrorStatus(error);
          if (status === undefined || status === 408 || status >= 500) {
            try {
              await rollbackCreate(client, payload.teamId, ownedUrl);
            } catch {
              ctx.warn('lemlist_webhook_create_rollback_unverified');
            }
          }
          throw error;
        }
        const checked = hook.safeParse(created);
        if (
          !checked.success ||
          checked.data.targetUrl !== ownedUrl ||
          !hasTeamScope(checked.data, payload.teamId) ||
          checked.data.disabled === true
        ) {
          const createdId = z
            .object({ _id: hookId, targetUrl: z.literal(ownedUrl) })
            .safeParse(created);
          if (createdId.success) {
            await removeHook(client, createdId.data._id);
          } else {
            await rollbackCreate(client, payload.teamId, ownedUrl);
          }
          throw createApiServiceError('Lemlist returned an unexpected webhook configuration.');
        }
        return {
          webhookRegistrationIdentifier: checked.data._id,
          webhookRegistrationPayload: { ...payload, hookId: checked.data._id, secret }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid Lemlist webhook registration.'
        );
        const client = new Client({ token: ctx.auth.token });
        await requireTeam(client, saved);
        await removeHook(client, saved.hookId);
      }
    },
    process: async ctx => {
      const { request } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `lemlist_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_not_allowed', 405, { Allow: 'POST' });
      let raw: unknown;
      try {
        raw = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return skip('body_invalid', 400);
      }
      // The provider echoes the secret in JSON; its protocol does not sign the body.
      const credential = z.object({ secret: z.string() }).safeParse(raw);
      if (
        !credential.success ||
        !timingSafeStringEqual(saved.data.secret, credential.data.secret)
      )
        return skip('secret_invalid', 401);
      const envelope = deliveryEnvelope.safeParse(raw);
      if (!envelope.success) return skip('envelope_invalid', 400);
      if (envelope.data.teamId !== saved.data.teamId) return skip('team_mismatch', 403);
      if (!Object.hasOwn(eventTypes, envelope.data.type)) return skip('type_unsupported', 200);
      const validated = eventSchema.safeParse(raw);
      if (!validated.success) return skip('envelope_invalid', 400);
      // The parsed event strips the echoed secret and unrelated contact/body fields.
      return {
        events: [
          { payload: validated.data, idempotencyKey: validated.data._id, matchers: [] }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  // Automatic groups route by the webhook target subscription.
  .routingMatchers(async () => [])
  .build();

export const emailActivity = SlateTrigger.create(spec, {
  key: 'email_activity',
  name: 'Email Activity',
  description: 'Fires when an email is sent, replied to, or bounced.'
})
  .triggerGroup(activityEvents)
  .input(emailEvent)
  .output(emailEvent.omit({ _id: true }).extend({ eventId: id }))
  .eventAttributes(['type', 'campaignId', 'leadId', 'contactId'])
  .matches(payload => emailEvent.safeParse(payload).success)
  .map(async ({ input: { _id, ...event } }) => ({
    type: eventTypes[event.type],
    id: _id,
    output: { eventId: _id, ...event }
  }))
  .build();

export const leadLifecycle = SlateTrigger.create(spec, {
  key: 'lead_lifecycle',
  name: 'Lead Lifecycle',
  description: 'Fires when a lead is added, launched, or ends its campaign.'
})
  .triggerGroup(activityEvents)
  .input(leadEvent)
  .output(leadEvent.omit({ _id: true }).extend({ eventId: id }))
  .eventAttributes(['type', 'campaignId', 'leadId', 'contactId'])
  .matches(payload => leadEvent.safeParse(payload).success)
  .map(async ({ input: { _id, ...event } }) => ({
    type: eventTypes[event.type],
    id: _id,
    output: { eventId: _id, ...event }
  }))
  .build();
