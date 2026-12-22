import { createHash, randomBytes } from 'node:crypto';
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

const tokenParam = 'receiver_token';
const kinds = [
  { event: 'proposal_accepted', key: 'proposal_accepted', name: 'Proposal Accepted' },
  { event: 'proposal_rejected', key: 'proposal_rejected', name: 'Proposal Rejected' },
  { event: 'proposal_sent', key: 'proposal_sent', name: 'Proposal Sent' },
  {
    event: 'proposal_activity_client_viewed_proposal',
    key: 'proposal_viewed',
    name: 'Proposal Viewed'
  }
] as const;
const eventNames = kinds.map(kind => kind.event);
const text = z.string().nullish();
const proposalSchema = z.looseObject({
  id: z.union([z.number(), z.string()]),
  title: text,
  status: text,
  public_url: text,
  currency: text,
  total_formatted: text,
  sent_at: text,
  accepted_at: text,
  client_id: z.union([z.number(), z.string()]).nullish(),
  client_name: text,
  client_business: text,
  client_email: text
});
const eventSchema = z.object({
  event_name: z.enum(eventNames),
  proposal: proposalSchema,
  deliveryKey: z.string().optional()
});
const outputSchema = z.object({
  proposalId: z.string(),
  title: z.string().nullable(),
  status: z.string().nullable(),
  publicUrl: z.string().nullable(),
  currency: z.string().nullable(),
  totalFormatted: z.string().nullable(),
  sentAt: z.string().nullable(),
  acceptedAt: z.string().nullable(),
  clientId: z.string().nullable(),
  clientName: z.string().nullable(),
  clientBusiness: z.string().nullable(),
  clientEmail: z.string().nullable()
});
const registrationSchema = z.object({
  accountId: z.string().min(1),
  endpointId: z.string().min(1),
  secret: z.string().regex(/^[a-f0-9]{64}$/)
});

const targetIdentifier = (accountId: string) => `nusii:account:${accountId}`;

export const proposalEvents = triggerGroup(spec, {
  key: 'proposal_events',
  name: 'Proposal Events',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw createApiServiceError('Unexpected Nusii page token.');
        const account = await new Client(ctx.auth).getAccount();
        return {
          targets: [
            {
              name: account.company,
              webhookTargetIdentifier: targetIdentifier(account.accountId),
              webhookTargetPayload: { accountId: account.accountId },
              metadata: { accountId: account.accountId },
              targetOwnership: 'multi_user'
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const client = new Client(ctx.auth);
        const { accountId } = await client.getAccount();
        if (ctx.input.webhookTargetIdentifier !== targetIdentifier(accountId))
          throw createApiServiceError('The Nusii account changed.');
        const url = new URL(ctx.input.webhookUrl);
        if (url.protocol !== 'https:')
          throw createApiServiceError('Nusii webhooks require an HTTPS URL.');
        const secret = randomBytes(32).toString('hex');
        url.searchParams.set(tokenParam, secret);
        const created = await client.createWebhookEndpoint(url.href, [...eventNames]);
        if (
          created.targetUrl !== url.href ||
          !eventNames.every(event => created.events.includes(event))
        ) {
          await client.deleteWebhookEndpoint(created.webhookEndpointId);
          throw createApiServiceError('Nusii did not create the requested webhook.');
        }
        return {
          webhookRegistrationIdentifier: created.webhookEndpointId,
          webhookRegistrationPayload: {
            accountId,
            endpointId: created.webhookEndpointId,
            secret
          }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registrationSchema,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Nusii webhook registration.'
        );
        const client = new Client(ctx.auth);
        if ((await client.getAccount()).accountId !== saved.accountId)
          throw createApiServiceError('The Nusii account changed.');
        try {
          await client.deleteWebhookEndpoint(saved.endpointId);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
        }
      }
    },
    process: async ctx => {
      const reject = (reason: string, status: number) =>
        skipWebhook(`nusii_webhook_${reason}`, { status });
      const saved = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST') return reject('method_invalid', 405);
      // Nusii does not sign deliveries; the private receiver URL authenticates them.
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
      const deliveryKey = createHash('sha256').update(raw).digest('hex');
      return {
        events: [
          {
            payload: { ...parsed.data, deliveryKey },
            idempotencyKey: deliveryKey,
            matchers: []
          }
        ],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async () => []) // Automatic webhooks route by target subscription.
  .build();

export const proposalTriggers = kinds.map(kind =>
  SlateTrigger.create(spec, {
    key: kind.key,
    name: kind.name,
    description: `Runs when ${kind.name.toLowerCase().replace('proposal ', 'a proposal is ')}.`
  })
    .triggerGroup(proposalEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['proposalId', 'status', 'clientId'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.event_name === kind.event;
    })
    .map(async ({ input: { proposal, deliveryKey } }) => ({
      type: `proposal.${kind.key.replace('proposal_', '')}`,
      // A proposal can be viewed or sent more than once.
      id: `${proposal.id}:${kind.key}:${deliveryKey}`,
      output: {
        proposalId: String(proposal.id),
        title: proposal.title ?? null,
        status: proposal.status ?? null,
        publicUrl: proposal.public_url ?? null,
        currency: proposal.currency ?? null,
        totalFormatted: proposal.total_formatted ?? null,
        sentAt: proposal.sent_at ?? null,
        acceptedAt: proposal.accepted_at ?? null,
        clientId: proposal.client_id == null ? null : String(proposal.client_id),
        clientName: proposal.client_name ?? null,
        clientBusiness: proposal.client_business ?? null,
        clientEmail: proposal.client_email ?? null
      }
    }))
    .build()
);
