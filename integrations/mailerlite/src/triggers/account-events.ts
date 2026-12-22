import {
  getUpstreamErrorStatus,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { mailerLiteServiceError as serviceError } from '../lib/errors';
import { spec } from '../spec';

const types = ['subscriber.created', 'campaign.sent'] as const;
const id = z.string().regex(/^\d+$/);
const accountId = z.union([id, z.number().int().nonnegative()]).transform(String);
const httpsUrl = z.string().refine(value => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === 'https:' && !url.username && !url.password && !url.hash;
});
const target = z.object({ accountId: id });
const registration = target.extend({
  hookId: id,
  url: httpsUrl,
  secret: z.string().min(1)
});
const hookIdentity = z.object({ id });
const envelope = z.object({ event: z.string(), account_id: accountId });
const subscriber = envelope.extend({
  event: z.literal(types[0]),
  id,
  email: z.string().min(1),
  status: z.string().min(1),
  created_at: z.string().datetime()
});
const campaign = envelope.extend({
  event: z.literal(types[1]),
  id,
  name: z.string(),
  total_recipients: z.number().int().nonnegative(),
  date: z.string().datetime()
});
const eventSchema = z.discriminatedUnion('event', [subscriber, campaign]);
const targetId = (accountId: string) => `mailerlite:account:${accountId}`;
const eventId = (event: z.infer<typeof eventSchema>) =>
  `${targetId(event.account_id)}:${event.event}:${event.id}`;
const automationPage = z.object({
  data: z.array(
    z.object({
      steps: z
        .array(
          z
            .object({
              type: z.string(),
              email: z.object({ account_id: accountId }).nullish()
            })
            .passthrough()
        )
        .nullish()
    })
  ),
  meta: z.object({
    current_page: z.number().int().positive(),
    last_page: z.number().int().positive()
  })
});
const getAccount = async (client: Client) => {
  // The API-token flow in MailerLite's CLI cannot list accounts; the campaign and
  // automation references document account_id on the account's own resources.
  const result = z
    .object({ data: z.array(z.object({ account_id: accountId })) })
    .safeParse(await client.listCampaigns({ limit: 1 }));
  if (!result.success)
    throw serviceError('MailerLite returned no valid campaign account identity.');
  const campaignAccount = result.data.data[0]?.account_id;
  if (campaignAccount !== undefined) return campaignAccount;

  for (let page = 1; page <= 3; page++) {
    const listed = automationPage.safeParse(await client.listAutomations({ limit: 10, page }));
    if (!listed.success || listed.data.meta.current_page !== page) {
      throw serviceError('MailerLite returned no valid automation page.');
    }
    const ids = new Set(
      listed.data.data.flatMap(automation =>
        (automation.steps ?? []).flatMap(step =>
          step.type === 'email' && step.email ? [step.email.account_id] : []
        )
      )
    );
    if (ids.size > 1)
      throw serviceError('MailerLite returned conflicting account identities.');
    const found = ids.values().next().value;
    if (found !== undefined) return found;
    if (page >= listed.data.meta.last_page) break;
  }
  return undefined;
};
const reject = (reason: string, status: number) =>
  skipWebhook(`mailerlite_webhook_${reason}`, {
    status,
    ...(status === 405 ? { headers: { Allow: 'POST' } } : {})
  });

export const accountEvents = triggerGroup(spec, {
  key: 'account_events',
  name: 'Subscriber and Campaign Events',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw serviceError('Unexpected MailerLite page token.');
        const client = new Client(ctx.auth);
        let accountId: string | undefined;
        try {
          accountId = await getAccount(client);
          if (accountId !== undefined) await client.listWebhooks();
        } catch (error) {
          if ([403, 404].includes(getUpstreamErrorStatus(error) ?? 0)) {
            return { targets: [], nextPageToken: null, isPartial: true };
          }
          throw error;
        }
        if (accountId === undefined) {
          ctx.warn({
            message: 'MailerLite webhook setup needs a readable campaign or automation email.',
            data: { reason: 'mailerlite_webhook_account_unavailable' }
          });
          return { targets: [], nextPageToken: null, isPartial: true };
        }
        return {
          targets: [
            {
              name: 'MailerLite account',
              webhookTargetIdentifier: targetId(accountId),
              webhookTargetPayload: { accountId },
              metadata: { accountId },
              targetOwnership: 'multi_user'
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const requested = target.safeParse(ctx.input.webhookTargetPayload);
        const url = httpsUrl.safeParse(ctx.input.webhookUrl);
        if (
          !requested.success ||
          !url.success ||
          ctx.input.webhookTargetIdentifier !== targetId(requested.data.accountId)
        ) {
          throw serviceError('Invalid MailerLite account target or webhook URL.');
        }
        const client = new Client(ctx.auth);
        if ((await getAccount(client)) !== requested.data.accountId)
          throw serviceError(
            'MailerLite account could not be verified. Check access to a campaign or automation email.'
          );
        const result = await client.createWebhook({
          name: 'Subscriber and campaign notifications',
          url: url.data,
          events: [...types],
          enabled: true,
          batchable: false
        });
        const created = hookIdentity
          .extend({
            url: httpsUrl,
            enabled: z.literal(true),
            batchable: z.literal(false),
            secret: registration.shape.secret,
            events: z.array(z.enum(types)).length(types.length)
          })
          .safeParse(result?.data);
        if (
          !created.success ||
          created.data.url !== url.data ||
          !types.every(type => created.data.events.includes(type))
        ) {
          const createdId = hookIdentity.safeParse(result?.data);
          if (createdId.success) await client.deleteWebhook(createdId.data.id);
          throw serviceError('MailerLite did not create the requested signed webhook.');
        }
        return {
          webhookRegistrationIdentifier: created.data.id,
          webhookRegistrationPayload: {
            accountId: requested.data.accountId,
            hookId: created.data.id,
            url: url.data,
            secret: created.data.secret
          }
        };
      },
      webhookUnregister: async ctx => {
        const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
        if (!saved.success)
          throw serviceError('Invalid saved MailerLite webhook registration.');
        const client = new Client(ctx.auth);
        const accountId = await getAccount(client);
        if (accountId !== undefined && accountId !== saved.data.accountId) {
          throw serviceError('MailerLite account changed.');
        }
        try {
          const existing = hookIdentity
            .extend({ url: httpsUrl, secret: registration.shape.secret })
            .safeParse((await client.getWebhook(saved.data.hookId))?.data);
          if (
            !existing.success ||
            existing.data.id !== saved.data.hookId ||
            existing.data.url !== saved.data.url ||
            existing.data.secret !== saved.data.secret
          ) {
            throw serviceError('MailerLite webhook no longer matches the saved registration.');
          }
          await client.deleteWebhook(saved.data.hookId);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404 || accountId !== saved.data.accountId)
            throw error;
          const page = z.object({
            data: z.array(hookIdentity),
            meta: z.object({ current_page: z.number().int(), last_page: z.number().int() })
          });
          for (let i = 1; i <= 10; i++) {
            const listed = page.safeParse(await client.listWebhooks(i));
            if (
              !listed.success ||
              listed.data.meta.current_page !== i ||
              listed.data.data.some(webhook => webhook.id === saved.data.hookId)
            )
              throw error;
            if (i >= listed.data.meta.last_page) return;
          }
          throw error;
        }
      }
    },
    process: async ctx => {
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      const request = ctx.input.request;
      if (request.method !== 'POST') return reject('method_invalid', 405);
      const signature = request.headers.get('signature') ?? '';
      if (!/^[a-f0-9]{64}$/.test(signature)) return reject('signature_invalid', 401);
      const raw = new Uint8Array(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: saved.data.secret,
          signature,
          digest: 'hex',
          payload: raw
        })
      )
        return reject('signature_invalid', 401);
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return reject('body_invalid', 400);
      }
      const parsed = envelope.safeParse(body);
      if (!parsed.success) return reject('body_invalid', 400);
      if (parsed.data.account_id !== saved.data.accountId)
        return reject('account_mismatch', 403);
      if (!types.some(type => type === parsed.data.event))
        return reject('event_unsupported', 200);
      const event = eventSchema.safeParse(body);
      if (!event.success) return reject('body_invalid', 400);
      return {
        // Automatic webhooks route by target subscription.
        events: [{ payload: event.data, matchers: [], idempotencyKey: eventId(event.data) }],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async () => []) // Automatic webhooks route by target subscription.
  .build();

export const subscriberCreated = SlateTrigger.create(spec, {
  key: 'subscriber_created',
  name: 'Subscriber Created'
})
  .triggerGroup(accountEvents)
  .input(subscriber)
  .output(
    z.object({
      subscriberId: id,
      email: z.string(),
      status: z.string(),
      createdAt: z.string()
    })
  )
  .eventAttributes(['subscriberId', 'status'])
  .matches(payload => subscriber.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: input.event,
    id: eventId(input),
    output: {
      subscriberId: input.id,
      email: input.email,
      status: input.status,
      createdAt: input.created_at
    }
  }))
  .build();

export const campaignSent = SlateTrigger.create(spec, {
  key: 'campaign_sent',
  name: 'Campaign Sent'
})
  .triggerGroup(accountEvents)
  .input(campaign)
  .output(
    z.object({
      campaignId: id,
      name: z.string(),
      totalRecipients: z.number(),
      sentAt: z.string()
    })
  )
  .eventAttributes(['campaignId'])
  .matches(payload => campaign.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: input.event,
    id: eventId(input),
    output: {
      campaignId: input.id,
      name: input.name,
      totalRecipients: input.total_recipients,
      sentAt: input.date
    }
  }))
  .build();
