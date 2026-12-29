import { randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const text = z.string().nullish();
const delivery = z.object({
  messageId: z.string().min(1),
  conversationId: text,
  messageChannel: text,
  messageSubject: text,
  messageBody: text,
  leadId: text,
  identityId: text,
  campaignId: text,
  campaignName: text,
  createdAt: z.number().nullish(),
  received: z.boolean().nullish(),
  messages: z.array(z.unknown()).nullish(),
  lead: z
    .object({
      firstName: text,
      lastName: text,
      email: text,
      persoEmail: text,
      linkedin: text,
      companyName: text,
      jobTitle: text,
      // CRM record IDs can be numeric.
      crmId: z.union([z.string(), z.number()]).nullish()
    })
    .nullish()
});
const eventSchema = z.object({
  messageId: z.string(),
  conversationId: z.string().nullable(),
  channel: z.string().nullable(),
  subject: z.string().nullable(),
  body: z.string().nullable(),
  leadId: z.string().nullable(),
  identityId: z.string().nullable(),
  campaignId: z.string().nullable(),
  campaignName: z.string().nullable(),
  sentAt: z.string().nullable(),
  lead: delivery.shape.lead.unwrap().unwrap().nullable()
});
// Messages arriving within about a minute share one call for the latest of them.
const burstMs = 120_000;
type Message = z.infer<typeof delivery>;
const received = (latest: Message): Message[] => {
  const earlier = (latest.messages ?? []).flatMap(row => {
    const parsed = delivery.safeParse(row);
    if (!parsed.success || parsed.data.messageId === latest.messageId) return [];
    const item = parsed.data;
    const age = (latest.createdAt ?? Number.NaN) - (item.createdAt ?? Number.NaN);
    if (!(age >= 0 && age <= burstMs)) return [];
    const same = item.conversationId === latest.conversationId;
    return [
      {
        ...item,
        leadId: latest.leadId,
        lead: latest.lead,
        identityId: item.identityId ?? (same ? latest.identityId : null),
        campaignId: item.campaignId ?? (same ? latest.campaignId : null),
        campaignName: item.campaignName ?? (same ? latest.campaignName : null)
      }
    ];
  });
  return [...earlier.reverse(), latest].filter(message => message.received === true);
};
const registration = z.object({ webhookId: z.string().min(1), secret: z.string().min(32) });
const member = z.object({ id: z.string().min(1), email: z.string().nullish() });

const currentMember = async (client: Client) =>
  parseWithServiceError(
    member,
    await client.getCurrentUser(),
    'La Growth Machine did not identify the connected member.'
  );
const targetId = (memberId: string) => `lagrowthmachine:${memberId}`;
const toIso = (ms: number | null | undefined) => {
  const date = new Date(ms ?? Number.NaN);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

export const leadMessages = triggerGroup(spec, {
  key: 'lead_messages',
  name: 'Lead Messages',
  description: 'Messages received from leads anywhere in the workspace inbox.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null) {
          throw createApiServiceError('Invalid La Growth Machine target page token.');
        }
        const current = await currentMember(new Client({ token: ctx.auth.token }));
        return {
          targets: [
            {
              name: current.email ?? 'La Growth Machine workspace',
              webhookTargetIdentifier: targetId(current.id),
              webhookTargetPayload: {},
              metadata: {},
              targetOwnership: 'single_user' as const
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const client = new Client({ token: ctx.auth.token });
        const current = await currentMember(client);
        if (ctx.input.webhookTargetIdentifier !== targetId(current.id)) {
          throw createApiServiceError('The La Growth Machine account changed.');
        }
        const secret = randomBytes(32).toString('hex');
        const url = new URL(ctx.input.webhookUrl);
        url.searchParams.set('token', secret);
        const created = parseWithServiceError(
          z.object({ id: z.string().min(1) }),
          await client.createInboxWebhook({
            url: url.href,
            name: `Lead messages ${secret.slice(0, 8)}`
          }),
          'La Growth Machine did not return the created webhook.'
        );
        return {
          webhookRegistrationIdentifier: created.id,
          webhookRegistrationPayload: { webhookId: created.id, secret }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved La Growth Machine webhook registration.'
        );
        await new Client({ token: ctx.auth.token }).deleteInboxWebhook(saved.webhookId);
      }
    },
    process: async ctx => {
      const reject = (reason: string, status: number) =>
        skipWebhook(`lagrowthmachine_webhook_${reason}`, { status });
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST') return reject('method_invalid', 405);
      const token = new URL(request.url).searchParams.get('token');
      if (!timingSafeStringEqual(saved.data.secret, token)) {
        return reject('token_invalid', 401);
      }
      let body: unknown;
      try {
        body = JSON.parse(await request.text());
      } catch {
        return reject('body_invalid', 400);
      }
      const parsed = delivery.safeParse(body);
      if (!parsed.success) return reject('body_unrecognized', 200);
      const messages = received(parsed.data);
      if (messages.length === 0) return reject('message_not_received', 200);
      return {
        events: messages.map(data => ({
          payload: {
            messageId: data.messageId,
            conversationId: data.conversationId ?? null,
            channel: data.messageChannel ?? null,
            subject: data.messageSubject ?? null,
            body: data.messageBody ?? null,
            leadId: data.leadId ?? null,
            identityId: data.identityId ?? null,
            campaignId: data.campaignId ?? null,
            campaignName: data.campaignName ?? null,
            sentAt: toIso(data.createdAt),
            lead: data.lead ?? null
          },
          matchers: [],
          idempotencyKey: data.messageId
        })),
        response: { status: 200 }
      };
    }
  })
  // Automatic webhooks route by target subscription.
  .routingMatchers(async () => [])
  .build();

export const leadMessageReceived = SlateTrigger.create(spec, {
  key: 'lead_message_received',
  name: 'Lead Message Received',
  description: 'A lead sent a LinkedIn or email message in any campaign or conversation.'
})
  .triggerGroup(leadMessages)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['channel', 'conversationId', 'leadId', 'campaignId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'message.received', id: input.messageId, output: input }))
  .build();
