import { createHash, randomBytes } from 'node:crypto';
import {
  getUpstreamErrorStatus,
  parseWithServiceError,
  rememberPageToken,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client, invalid } from '../lib/client';
import { spec } from '../spec';

const secretHeader = 'x-campaign-event-secret';
const uuid = z.uuid();
const target = z.object({ workspace: uuid });
const registration = target.extend({
  hookId: uuid,
  secret: z.string().regex(/^[0-9a-f]{64}$/)
});
const hookIdentity = z.object({ id: uuid, organization: uuid });
const createdHook = hookIdentity.extend({
  target_hook_url: z.string(),
  delivery_type: z.literal('http'),
  campaign: z.null(),
  event_type: z.literal('all_events'),
  status: z.literal(1),
  headers: z.record(z.string(), z.string())
});
const eventKinds = [
  'email_sent',
  'reply_received',
  'email_bounced',
  'lead_unsubscribed',
  'lead_interested',
  'campaign_completed'
] as const;
const eventType = z.enum(eventKinds);
const envelope = z.object({
  event_type: z.string().min(1),
  workspace: uuid
});
const eventSchema = envelope
  .extend({
    event_type: eventType,
    timestamp: z.iso.datetime({ offset: true }),
    campaign_id: uuid,
    campaign_name: z.string(),
    lead_email: z.string().nullish(),
    email_account: z.string().nullish(),
    email_id: z.string().nullish(),
    step: z.number().nullish(),
    variant: z.number().nullish()
  })
  .passthrough();
type Event = z.infer<typeof eventSchema>;
const eventKey = (event: Event) =>
  createHash('sha256')
    .update(
      JSON.stringify([
        event.workspace,
        event.campaign_id,
        event.event_type,
        event.timestamp,
        event.lead_email,
        event.email_account,
        event.email_id,
        event.step,
        event.variant
      ])
    )
    .digest('hex');
const targetId = (workspace: string) => `workspace:${workspace}`;

const currentWorkspace = async (client: Client) =>
  parseWithServiceError(
    z.object({ id: uuid, name: z.string().min(1) }),
    await client.getCurrentWorkspace(),
    'Instantly did not return a valid workspace identity.'
  );

const deleteWebhook = async (client: Client, workspace: string, hookId: string) => {
  try {
    const deleted = parseWithServiceError(
      hookIdentity,
      await client.deleteWebhook(hookId),
      'Instantly did not confirm the webhook deletion.'
    );
    if (deleted.id !== hookId || deleted.organization !== workspace)
      throw invalid('Instantly confirmed deletion for a different webhook.');
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;
    const seen = new Set<string>();
    let cursor: string | undefined;
    for (let count = 0; count < 10; count++) {
      const { items, next_starting_after: next } = await client.listWebhooks(cursor);
      if (
        items.some(item => {
          const identity = hookIdentity.safeParse(item);
          return (
            !identity.success ||
            identity.data.organization !== workspace ||
            identity.data.id === hookId
          );
        })
      )
        throw error;
      if (!next) return;
      if (!rememberPageToken(seen, next)) throw error;
      cursor = next;
    }
    throw error;
  }
};

export const campaignEvents = triggerGroup(spec, {
  key: 'campaign_events',
  name: 'Campaign Events',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken != null) throw invalid('Invalid workspace page token.');
        const client = new Client(ctx.auth);
        let current: Awaited<ReturnType<typeof currentWorkspace>>;
        try {
          current = await currentWorkspace(client);
          await client.listWebhooks();
        } catch (error) {
          if ([403, 404].includes(getUpstreamErrorStatus(error) ?? 0))
            return { targets: [], nextPageToken: null };
          throw error;
        }
        return {
          targets: [
            {
              webhookTargetIdentifier: targetId(current.id),
              webhookTargetPayload: { workspace: current.id },
              targetOwnership: 'multi_user',
              metadata: { workspaceId: current.id },
              name: current.name
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const saved = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Instantly webhook target.'
        );
        const client = new Client(ctx.auth);
        if (
          ctx.input.webhookTargetIdentifier !== targetId(saved.workspace) ||
          (await currentWorkspace(client)).id !== saved.workspace
        )
          throw invalid(
            'The Instantly webhook target no longer matches the connected workspace.'
          );
        const url = z.url({ protocol: /^https$/ }).safeParse(ctx.input.webhookUrl);
        if (!url.success || new URL(url.data).username || new URL(url.data).password)
          throw invalid('Instantly needs an HTTPS webhook URL without URL credentials.');
        const secret = randomBytes(32).toString('hex');
        const raw = await client.createCampaignEventWebhook(url.data, secretHeader, secret);
        const identity = hookIdentity.safeParse(raw);
        const created = createdHook.safeParse(raw);
        if (
          !created.success ||
          created.data.organization !== saved.workspace ||
          created.data.target_hook_url !== url.data ||
          !Object.entries(created.data.headers).some(
            ([name, value]) => name.toLowerCase() === secretHeader && value === '••••••'
          )
        ) {
          if (identity.success && identity.data.organization === saved.workspace)
            await deleteWebhook(client, saved.workspace, identity.data.id);
          throw invalid('Instantly did not confirm the requested webhook configuration.');
        }
        return {
          webhookRegistrationIdentifier: created.data.id,
          webhookRegistrationPayload: { ...saved, hookId: created.data.id, secret }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Instantly webhook.'
        );
        const client = new Client(ctx.auth);
        if ((await currentWorkspace(client)).id !== saved.workspace)
          throw invalid('The webhook belongs to a different Instantly workspace.');
        await deleteWebhook(client, saved.workspace, saved.hookId);
      }
    },
    process: async ctx => {
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn(`instantly_webhook_${reason}`);
        return skipWebhook(`instantly_webhook_${reason}`, { status, headers, body: '' });
      };
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      const request = ctx.input.request;
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const secret = request.headers.get(secretHeader);
      if (
        !secret ||
        !/^[0-9a-f]{64}$/.test(secret) ||
        !timingSafeStringEqual(secret, saved.data.secret)
      )
        return skip('secret_invalid', 401);
      let raw: unknown;
      try {
        raw = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return skip('json_invalid', 400);
      }
      const identity = envelope.safeParse(raw);
      if (!identity.success) return skip('envelope_invalid', 400);
      if (identity.data.workspace !== saved.data.workspace)
        return skip('workspace_mismatch', 403);
      if (!eventType.safeParse(identity.data.event_type).success)
        return skip('event_unsupported', 200);
      const event = eventSchema.safeParse(raw);
      if (!event.success) return skip('event_invalid', 400);
      // Instantly supplies a static secret and event time, not a signed attempt time.
      const age = Date.now() - Date.parse(event.data.timestamp);
      if (age < -300_000 || age > 86_400_000) return skip('timestamp_outside_window', 401);
      return {
        events: [{ payload: event.data, matchers: [], idempotencyKey: eventKey(event.data) }],
        response: { status: 200, body: '' }
      };
    }
  })
  // Automatic webhook delivery is routed through the workspace target subscription.
  .routingMatchers(async () => [])
  .build();

const names = {
  email_sent: 'Campaign Email Sent',
  reply_received: 'Campaign Reply Received',
  email_bounced: 'Campaign Email Bounced',
  lead_unsubscribed: 'Lead Unsubscribed',
  lead_interested: 'Lead Marked Interested',
  campaign_completed: 'Campaign Completed'
} satisfies Record<(typeof eventKinds)[number], string>;

const outputSchema = z.object({
  workspaceId: uuid,
  campaignId: uuid,
  campaignName: z.string(),
  occurredAt: z.string(),
  leadEmail: z.string().nullable(),
  payload: eventSchema
});
export const campaignTriggers = eventKinds.map(key =>
  SlateTrigger.create(spec, { key, name: names[key] })
    .triggerGroup(campaignEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['workspaceId', 'campaignId', 'leadEmail'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return event.success && event.data.event_type === key;
    })
    .map(async ({ input }) => ({
      type: `campaign.${key}`,
      id: eventKey(input),
      output: {
        workspaceId: input.workspace,
        campaignId: input.campaign_id,
        campaignName: input.campaign_name,
        occurredAt: input.timestamp,
        leadEmail: input.lead_email ?? null,
        payload: input
      }
    }))
    .build()
);
