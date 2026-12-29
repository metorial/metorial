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
import { nullableText, record } from '../lib/response';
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
const viewedEvent = 'proposal_activity_client_viewed_proposal';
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
// View events carry a `proposal_activity` instead of a `proposal`:
// https://github.com/Nusii/nusii-typescript/blob/main/src/webhooks.ts
const activitySchema = z.looseObject({
  proposal_public_id: text,
  proposal_title: text,
  proposal_status: text,
  proposal_sent_at: text,
  client_name: text,
  client_business: text,
  client_email: text
});
const eventSchema = z
  .object({
    event_name: z.enum(eventNames),
    proposal: proposalSchema.optional(),
    proposal_activity: activitySchema.optional(),
    deliveryKey: z.string().optional()
  })
  // A view that carries the proposal itself is still accepted and needs no lookup.
  .refine(event =>
    Boolean(event.proposal ?? (event.event_name === viewedEvent && event.proposal_activity))
  );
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

// An activity identifies its proposal only by public ID, which the proposal list searches:
// https://developer.nusii.com/#get-all-proposals
const findViewedProposal = async (
  client: Client,
  activity: z.infer<typeof activitySchema>
): Promise<z.infer<typeof proposalSchema>> => {
  const publicId = activity.proposal_public_id;
  if (!publicId)
    throw createApiServiceError('The Nusii view event does not identify its proposal.');
  // Archived proposals are listed separately.
  for (const archived of [false, true]) {
    const { items } = await client.listProposals({ query: publicId, archived, perPage: 100 });
    const found = items.find(item => item.publicId === publicId);
    if (!found) continue;
    const attributes = record(found.raw?.attributes, 'proposal attributes');
    return {
      id: found.proposalId,
      title: activity.proposal_title ?? found.title,
      status: activity.proposal_status ?? found.status,
      currency: found.currency,
      sent_at: activity.proposal_sent_at,
      accepted_at: nullableText(attributes.accepted_at, 'acceptance date'),
      client_id: found.clientId,
      client_name: activity.client_name,
      client_business: activity.client_business,
      client_email: activity.client_email
    };
  }
  throw createApiServiceError('The viewed Nusii proposal could not be found.');
};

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
    .map(async ({ auth, input }) => {
      const proposal =
        input.proposal ??
        (await findViewedProposal(new Client(auth), input.proposal_activity!));
      return {
        type: `proposal.${kind.key.replace('proposal_', '')}`,
        // A proposal can be viewed or sent more than once.
        id: `${proposal.id}:${kind.key}:${input.deliveryKey}`,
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
      };
    })
    .build()
);
