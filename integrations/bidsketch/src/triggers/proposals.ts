import { createHash, randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { BidsketchClient } from '../lib/client';
import { spec } from '../spec';

const tokenParam = 'receiver_token';
const actions = ['accepted', 'declined', 'viewed'] as const;
const eventName = z.enum(['proposal_accepted', 'proposal_declined', 'proposal_viewed']);
const dataSchema = z.looseObject({
  id: z.number().int(),
  name: z.string().nullish(),
  status: z.string().nullish(),
  total: z.union([z.number(), z.string()]).nullish(),
  currency: z.string().nullish(),
  app_url: z.string().nullish(),
  updated_at: z.string().nullish(),
  client: z.looseObject({ id: z.number().nullish(), name: z.string().nullish() }).nullish()
});
const eventSchema = z.object({ event: eventName, data: dataSchema });
const outputSchema = z.object({
  proposalId: z.number(),
  name: z.string().nullable(),
  status: z.string().nullable(),
  total: z.string().nullable(),
  currency: z.string().nullable(),
  clientId: z.number().nullable(),
  clientName: z.string().nullable(),
  appUrl: z.string().nullable(),
  updatedAt: z.string().nullable()
});
const hookSchema = z.object({ id: z.number().int().positive() });
const registrationSchema = z.object({
  hookIds: z.array(z.number().int().positive()).min(1),
  secret: z.string().regex(/^[a-f0-9]{64}$/),
  account: z.string().min(1)
});

const targetIdentifier = (token: string) => `bidsketch:${seenEntryKey(token)}`;

export const proposalEvents = triggerGroup(spec, {
  key: 'proposal_events',
  name: 'Proposal Events',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw createApiServiceError('Unexpected Bidsketch page token.');
        const identifier = targetIdentifier(ctx.auth.token);
        return {
          targets: [
            {
              name: 'Bidsketch account',
              webhookTargetIdentifier: identifier,
              webhookTargetPayload: {},
              metadata: {},
              targetOwnership: 'single_user'
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        if (ctx.input.webhookTargetIdentifier !== targetIdentifier(ctx.auth.token))
          throw createApiServiceError('The Bidsketch API token changed.');
        const url = new URL(ctx.input.webhookUrl);
        if (url.protocol !== 'https:')
          throw createApiServiceError('Bidsketch webhooks require an HTTPS URL.');
        const secret = randomBytes(32).toString('hex');
        url.searchParams.set(tokenParam, secret);
        const client = new BidsketchClient(ctx.auth.token);
        const hookIds: number[] = [];
        try {
          for (const event of eventName.options) {
            const created = parseWithServiceError(
              hookSchema,
              await client.createWebhook(event, url.href),
              'Bidsketch did not return the created webhook.'
            );
            hookIds.push(created.id);
          }
        } catch (error) {
          for (const id of hookIds) await client.deleteWebhook(id);
          throw error;
        }
        return {
          webhookRegistrationIdentifier: hookIds.join(','),
          webhookRegistrationPayload: {
            hookIds,
            secret,
            account: createHash('sha256').update(ctx.auth.token).digest('hex')
          }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registrationSchema,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Bidsketch webhook registration.'
        );
        const client = new BidsketchClient(ctx.auth.token);
        const sameToken =
          createHash('sha256').update(ctx.auth.token).digest('hex') === saved.account;
        for (const id of saved.hookIds) {
          try {
            await client.deleteWebhook(id);
          } catch (error) {
            // Another account's token also gets 404, so only the creating token confirms removal.
            if (getUpstreamErrorStatus(error) !== 404 || !sameToken) throw error;
          }
        }
      }
    },
    process: async ctx => {
      const reject = (reason: string, status: number) =>
        skipWebhook(`bidsketch_webhook_${reason}`, { status });
      const saved = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST') return reject('method_invalid', 405);
      // Bidsketch does not sign deliveries; the private receiver URL authenticates them.
      const token = new URL(request.url).searchParams.get(tokenParam);
      if (!token || !timingSafeStringEqual(saved.data.secret, token))
        return reject('secret_invalid', 401);
      const raw = await request.text();
      let body: unknown;
      try {
        body = JSON.parse(raw);
      } catch {
        return reject('body_invalid', 400);
      }
      const parsed = eventSchema.safeParse(body);
      if (!parsed.success) return reject('event_unsupported', 200);
      return {
        events: [
          {
            payload: parsed.data,
            idempotencyKey: createHash('sha256').update(raw).digest('hex'),
            matchers: []
          }
        ],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async () => []) // Automatic webhooks route by target subscription.
  .build();

export const proposalTriggers = actions.map(action =>
  SlateTrigger.create(spec, {
    key: `proposal_${action}`,
    name: `Proposal ${action[0]?.toUpperCase()}${action.slice(1)}`,
    description: `Runs when a proposal is ${action}.`
  })
    .triggerGroup(proposalEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['proposalId', 'status', 'clientId'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.event === `proposal_${action}`;
    })
    .map(async ({ input: { data } }) => ({
      type: `proposal.${action}`,
      id: `${data.id}:${action}:${data.updated_at ?? ''}`,
      output: {
        proposalId: data.id,
        name: data.name ?? null,
        status: data.status ?? null,
        total: data.total == null ? null : String(data.total),
        currency: data.currency ?? null,
        clientId: data.client?.id ?? null,
        clientName: data.client?.name ?? null,
        appUrl: data.app_url ?? null,
        updatedAt: data.updated_at ?? null
      }
    }))
    .build()
);
