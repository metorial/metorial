import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { WhopClient } from '../lib/client';
import { spec } from '../spec';

const types = [
  'payment.succeeded',
  'payment.failed',
  'membership.activated',
  'membership.deactivated'
] as const;

const accountId = z.string().min(1);
const targetSchema = z.object({ accountId });
const registrationSchema = z.object({
  accountId,
  webhookId: z.string().min(1),
  secret: z.string().min(1)
});
const createdSchema = z.looseObject({
  id: z.string().min(1),
  webhook_secret: z.string().min(1)
});
const listSchema = z.looseObject({
  data: z.array(z.looseObject({ id: z.string() })),
  page_info: z.looseObject({
    end_cursor: z.string().nullish(),
    has_next_page: z.boolean().nullish()
  })
});
const accountsSchema = z.looseObject({
  data: z.array(z.looseObject({ id: z.string().min(1), title: z.string().nullish() })),
  page_info: listSchema.shape.page_info
});
const eventSchema = z.object({
  id: z.string().min(1),
  type: z.enum(types),
  timestamp: z.string(),
  accountId: z.string(),
  data: z.looseObject({ id: z.string().min(1) })
});
const bodySchema = z.looseObject({
  id: z.string().min(1),
  type: z.string(),
  timestamp: z.string(),
  account_id: z.string().nullish(),
  company_id: z.string().nullish(),
  data: z.unknown()
});

const targetIdentifier = (id: string) => `whop:account:${id}`;
const target = (id: string, name: string) => ({
  name,
  webhookTargetIdentifier: targetIdentifier(id),
  webhookTargetPayload: { accountId: id },
  metadata: { accountId: id },
  targetOwnership: 'single_user' as const
});

export let accountEvents = triggerGroup(spec, {
  key: 'account_events',
  name: 'Account Events',
  description: 'Payment and membership events. Requires permission to manage webhooks.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        let pageToken = ctx.input.pageToken;
        if (ctx.config.companyId) {
          return {
            targets: [target(ctx.config.companyId, ctx.config.companyId)],
            nextPageToken: null
          };
        }
        let page = parseWithServiceError(
          accountsSchema,
          await new WhopClient(ctx.auth.token).listAccounts({
            first: 50,
            after: pageToken ?? undefined
          }),
          'Whop returned an invalid account list.'
        );
        return {
          targets: page.data.map(account => target(account.id, account.title || account.id)),
          nextPageToken: page.page_info.has_next_page
            ? (page.page_info.end_cursor ?? null)
            : null
        };
      },
      webhookRegister: async ctx => {
        let { accountId } = parseWithServiceError(
          targetSchema,
          ctx.input.webhookTargetPayload,
          'Invalid Whop account target.'
        );
        if (ctx.input.webhookTargetIdentifier !== targetIdentifier(accountId)) {
          throw createApiServiceError('Invalid Whop account target.');
        }
        let raw = await new WhopClient(ctx.auth.token).createWebhook({
          url: ctx.input.webhookUrl,
          resource_id: accountId,
          events: [...types]
        });
        let created = parseWithServiceError(
          createdSchema,
          raw,
          'Whop did not return the webhook and its signing secret.'
        );
        return {
          webhookRegistrationIdentifier: created.id,
          webhookRegistrationPayload: {
            accountId,
            webhookId: created.id,
            secret: created.webhook_secret
          }
        };
      },
      webhookUnregister: async ctx => {
        let saved = parseWithServiceError(
          registrationSchema,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Whop webhook registration.'
        );
        let client = new WhopClient(ctx.auth.token);
        try {
          await client.deleteWebhook(saved.webhookId);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
          let after: string | undefined;
          for (let page = 0; page < 10; page++) {
            let hooks = parseWithServiceError(
              listSchema,
              await client.listWebhooks({ accountId: saved.accountId, after }),
              'Whop returned an invalid webhook list.'
            );
            if (hooks.data.some(hook => hook.id === saved.webhookId)) throw error;
            if (!hooks.page_info.has_next_page) return;
            after = hooks.page_info.end_cursor ?? undefined;
            if (!after) throw error;
          }
          throw error;
        }
      }
    },
    process: async ctx => {
      let saved = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return skipWebhook('whop_registration_invalid', { status: 500 });
      let { request } = ctx.input;
      let id = request.headers.get('webhook-id');
      let timestamp = request.headers.get('webhook-timestamp') ?? '';
      let raw = await request.text();
      let age = Math.abs(Date.now() / 1000 - Number(timestamp));
      let valid =
        !!id &&
        /^\d+$/.test(timestamp) &&
        age <= 300 &&
        (request.headers.get('webhook-signature') ?? '')
          .split(' ')
          .filter(part => part.startsWith('v1,'))
          .some(part =>
            verifyHmacSignature({
              signature: part.slice(3),
              secret: saved.data.secret,
              payload: `${id}.${timestamp}.${raw}`,
              digest: 'base64'
            })
          );
      if (!valid) return skipWebhook('whop_signature_invalid', { status: 401 });
      let json: unknown;
      try {
        json = JSON.parse(raw);
      } catch {
        return skipWebhook('whop_body_invalid', { status: 400 });
      }
      let body = bodySchema.safeParse(json);
      if (!body.success) return skipWebhook('whop_body_invalid', { status: 400 });
      let event = eventSchema.safeParse({
        ...body.data,
        accountId: body.data.account_id ?? body.data.company_id ?? saved.data.accountId
      });
      if (!event.success) return skipWebhook('whop_event_unsupported');
      // Client secrets and license keys grant access on their own.
      let { client_secret: _secret, license_key: _license, ...data } = event.data.data;
      let membership = z.looseObject({}).safeParse(data.membership);
      if (membership.success) data.membership = { ...membership.data, license_key: undefined };
      return {
        events: [
          { payload: { ...event.data, data }, idempotencyKey: event.data.id, matchers: [] }
        ],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async () => [])
  .build();

const text = (value: unknown) => (typeof value === 'string' ? value : null);
const nestedId = (value: unknown) => {
  let parsed = z.looseObject({ id: z.string() }).safeParse(value);
  return parsed.success ? parsed.data.id : null;
};

const base = {
  accountId: z.string(),
  occurredAt: z.string(),
  status: z.string().nullable(),
  userId: z.string().nullable(),
  productId: z.string().nullable(),
  planId: z.string().nullable()
};
const common = (input: z.infer<typeof eventSchema>) => ({
  accountId: input.accountId,
  occurredAt: input.timestamp,
  status: text(input.data.status),
  userId: nestedId(input.data.user),
  productId: nestedId(input.data.product),
  planId: nestedId(input.data.plan)
});

export let paymentEvent = SlateTrigger.create(spec, {
  key: 'payment_event',
  name: 'Payment Succeeded or Failed'
})
  .triggerGroup(accountEvents)
  .input(eventSchema)
  .output(
    z.object({
      paymentId: z.string(),
      ...base,
      total: z.number().nullable(),
      currency: z.string().nullable(),
      membershipId: z.string().nullable()
    })
  )
  .matches(payload => !!eventSchema.safeParse(payload).data?.type.startsWith('payment.'))
  .map(async ({ input }) => ({
    type: input.type,
    id: input.id,
    output: {
      paymentId: input.data.id,
      ...common(input),
      total: typeof input.data.total === 'number' ? input.data.total : null,
      currency: text(input.data.currency),
      membershipId: nestedId(input.data.membership)
    }
  }))
  .build();

export let membershipEvent = SlateTrigger.create(spec, {
  key: 'membership_event',
  name: 'Membership Activated or Deactivated'
})
  .triggerGroup(accountEvents)
  .input(eventSchema)
  .output(z.object({ membershipId: z.string(), ...base }))
  .matches(payload => !!eventSchema.safeParse(payload).data?.type.startsWith('membership.'))
  .map(async ({ input }) => ({
    type: input.type,
    id: input.id,
    output: { membershipId: input.data.id, ...common(input) }
  }))
  .build();
