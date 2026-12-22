import { randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const text = z.string().nullish();
const id = z.number().int().positive();
const eventSchema = z.object({
  event: z.enum(['click', 'link.created']),
  timestamp: z.string(),
  link: z.object({
    id,
    workspace_id: id,
    name: text,
    full_url: text,
    destination: text,
    url: text
  }),
  click: z
    .object({
      id: z.string().min(1),
      country: text,
      platform: text,
      browser_name: text,
      referer: text,
      destination: text,
      bot_name: text,
      visitor_id: text,
      params: z.record(z.string(), z.unknown()).nullish()
    })
    .nullish()
});
const outputSchema = z.object({
  linkId: z.number(),
  workspaceId: z.number(),
  linkName: z.string().nullable(),
  shortUrl: z.string().nullable(),
  destinationUrl: z.string().nullable(),
  occurredAt: z.string(),
  clickId: z.string().nullable(),
  country: z.string().nullable(),
  platform: z.string().nullable(),
  browser: z.string().nullable(),
  referrer: z.string().nullable(),
  botName: z.string().nullable(),
  visitorId: z.string().nullable(),
  params: z.record(z.string(), z.unknown()).nullable()
});

const target = z.object({ workspaceId: id });
const registration = target.extend({ url: z.string().url(), token: z.string().min(1) });
const identifier = (workspaceId: number) => `linkly:workspace:${workspaceId}`;

const reject = (reason: string, status: number) =>
  skipWebhook(`linkly_webhook_${reason}`, { status, body: '' });

export const workspaceEvents = triggerGroup(spec, {
  key: 'workspace_events',
  name: 'Workspace Events',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw createApiServiceError('Unexpected Linkly page token.');
        const { workspaceId } = ctx.auth;
        return {
          targets: [
            {
              name: `Linkly workspace ${workspaceId}`,
              webhookTargetIdentifier: identifier(workspaceId),
              webhookTargetPayload: { workspaceId },
              metadata: { workspaceId },
              targetOwnership: 'single_user' as const
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const requested = target.safeParse(ctx.input.webhookTargetPayload);
        if (
          !requested.success ||
          requested.data.workspaceId !== ctx.auth.workspaceId ||
          ctx.input.webhookTargetIdentifier !== identifier(ctx.auth.workspaceId) ||
          !ctx.input.webhookUrl.startsWith('https://')
        )
          throw createApiServiceError('Invalid Linkly workspace target or webhook URL.');
        const token = randomBytes(32).toString('hex');
        const receiver = new URL(ctx.input.webhookUrl);
        receiver.searchParams.set('token', token);
        const url = receiver.toString();
        const client = new Client(ctx.auth);
        const created = await client.createWorkspaceWebhook(url);
        if (created?.id !== url) {
          await client.deleteWorkspaceWebhook(url);
          throw createApiServiceError('Linkly did not create the requested webhook.');
        }
        return {
          webhookRegistrationIdentifier: identifier(ctx.auth.workspaceId),
          webhookRegistrationPayload: { workspaceId: ctx.auth.workspaceId, url, token }
        };
      },
      webhookUnregister: async ctx => {
        const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
        if (!saved.success)
          throw createApiServiceError('Invalid saved Linkly webhook registration.');
        if (saved.data.workspaceId !== ctx.auth.workspaceId)
          throw createApiServiceError('The Linkly workspace does not match this webhook.');
        const client = new Client(ctx.auth);
        try {
          await client.deleteWorkspaceWebhook(saved.data.url);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
          const hooks = z
            .array(z.object({ id: z.string() }))
            .safeParse(await client.listWorkspaceWebhooks());
          if (!hooks.success || hooks.data.some(hook => hook.id === saved.data.url))
            throw error;
        }
      }
    },
    process: async ctx => {
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST') return reject('method_invalid', 405);
      // Linkly does not sign deliveries; the secret query token authenticates them.
      const token = new URL(request.url).searchParams.get('token') ?? '';
      if (!timingSafeStringEqual(saved.data.token, token)) return reject('token_invalid', 401);
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return reject('body_invalid', 400);
      }
      const parsed = eventSchema.safeParse(body);
      if (!parsed.success) return reject('event_unsupported', 200);
      const { event, link, click } = parsed.data;
      if (link.workspace_id !== saved.data.workspaceId)
        return reject('workspace_mismatch', 403);
      if (event === 'click' && !click) return reject('body_invalid', 400);
      return {
        events: [
          {
            payload: parsed.data,
            idempotencyKey: `linkly:${event}:${event === 'click' ? click?.id : link.id}`,
            matchers: []
          }
        ],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async () => []) // Automatic webhooks route by target subscription.
  .build();

export const workspaceTriggers = [
  { event: 'click' as const, key: 'link_clicked', name: 'Link Clicked', type: 'link.clicked' },
  {
    event: 'link.created' as const,
    key: 'link_created',
    name: 'Link Created',
    type: 'link.created'
  }
].map(({ event, key, name, type }) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(workspaceEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['linkId', 'workspaceId'])
    .matches(payload => eventSchema.safeParse(payload).data?.event === event)
    .map(async ({ input: { link, click, timestamp } }) => ({
      type,
      id: click?.id ?? `link-${link.id}`,
      output: {
        linkId: link.id,
        workspaceId: link.workspace_id,
        linkName: link.name ?? null,
        shortUrl: link.full_url ?? null,
        destinationUrl: click?.destination ?? link.destination ?? link.url ?? null,
        occurredAt: timestamp,
        clickId: click?.id ?? null,
        country: click?.country ?? null,
        platform: click?.platform ?? null,
        browser: click?.browser_name ?? null,
        referrer: click?.referer ?? null,
        botName: click?.bot_name ?? null,
        visitorId: click?.visitor_id ?? null,
        params: click?.params ?? null
      }
    }))
    .build()
);
