import { createHash } from 'node:crypto';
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

let eventTypes = [
  'transaction.succeeded',
  'contact.created',
  'ticket.created',
  'refund.created',
  'plan.created',
  'plan.updated',
  'plan.canceled',
  'plan.failed',
  'plan.paused',
  'plan.resumed'
];

let eventSchema = z.looseObject({
  event: z.string(),
  data: z.looseObject({ id: z.union([z.string().min(1), z.number()]) })
});

let savedSchema = z.object({
  accountId: z.string().min(1),
  webhookId: z.string().min(1),
  secret: z.string().min(1)
});

let targetIdentifier = (accountId: string) => `givebutter:account:${accountId}`;

let getAccount = async (client: Client) => {
  let account = parseWithServiceError(
    z.looseObject({
      id: z.union([z.string().min(1), z.number()]),
      name: z.string().nullish()
    }),
    await client.getAccount(),
    'Givebutter returned no account identity.'
  );
  return { id: String(account.id), name: account.name || `Account ${account.id}` };
};

export let events = triggerGroup(spec, {
  key: 'events',
  name: 'Fundraising Events',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null) {
          throw createApiServiceError('Unexpected Givebutter page token.');
        }
        let account = await getAccount(new Client(ctx.auth));
        return {
          targets: [
            {
              name: account.name,
              webhookTargetIdentifier: targetIdentifier(account.id),
              webhookTargetPayload: { accountId: account.id },
              metadata: { accountId: account.id },
              targetOwnership: 'multi_user'
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        let target = parseWithServiceError(
          z.object({ accountId: z.string().min(1) }),
          ctx.input.webhookTargetPayload,
          'Invalid Givebutter webhook target.'
        );
        if (
          ctx.input.webhookTargetIdentifier !== targetIdentifier(target.accountId) ||
          !ctx.input.webhookUrl.startsWith('https://')
        ) {
          throw createApiServiceError('Invalid Givebutter webhook target or URL.');
        }
        let client = new Client(ctx.auth);
        if ((await getAccount(client)).id !== target.accountId) {
          throw createApiServiceError('The connected Givebutter account changed.');
        }
        let raw = await client.createWebhook({
          url: ctx.input.webhookUrl,
          events: eventTypes
        });
        let created = z
          .looseObject({
            id: z.union([z.string().min(1), z.number()]),
            url: z.string(),
            enabled: z.boolean(),
            events: z.array(z.string()),
            signature: z.string().min(1)
          })
          .safeParse(raw);
        if (
          !created.success ||
          created.data.url !== ctx.input.webhookUrl ||
          !created.data.enabled ||
          !eventTypes.every(type => created.data.events.includes(type))
        ) {
          let id = z.looseObject({ id: z.union([z.string(), z.number()]) }).safeParse(raw);
          if (id.success) await client.deleteWebhook(String(id.data.id));
          throw createApiServiceError('Givebutter did not create the requested webhook.');
        }
        return {
          webhookRegistrationIdentifier: String(created.data.id),
          webhookRegistrationPayload: {
            accountId: target.accountId,
            webhookId: String(created.data.id),
            secret: created.data.signature
          }
        };
      },
      webhookUnregister: async ctx => {
        let saved = parseWithServiceError(
          savedSchema,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Givebutter webhook registration.'
        );
        let client = new Client(ctx.auth);
        if ((await getAccount(client)).id !== saved.accountId) {
          throw createApiServiceError('The connected Givebutter account changed.');
        }
        try {
          await client.deleteWebhook(saved.webhookId);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
        }
      }
    },
    process: async ctx => {
      let saved = savedSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) {
        return skipWebhook('givebutter_registration_invalid', { status: 500 });
      }
      let request = ctx.input.request;
      if (request.method !== 'POST') {
        return skipWebhook('givebutter_method_invalid', { status: 405 });
      }
      if (!timingSafeStringEqual(saved.data.secret, request.headers.get('signature'))) {
        return skipWebhook('givebutter_signature_invalid', { status: 401 });
      }
      let raw = await request.text();
      let body: unknown;
      try {
        body = JSON.parse(raw);
      } catch {
        return skipWebhook('givebutter_body_invalid', { status: 400 });
      }
      let parsed = eventSchema.safeParse(body);
      if (!parsed.success || !eventTypes.includes(parsed.data.event)) {
        return skipWebhook('givebutter_event_unsupported');
      }
      // The ticket PDF link opens the ticket without a login.
      let { pdf, ...data } = parsed.data.data;
      return {
        events: [
          {
            payload: { ...parsed.data, data },
            idempotencyKey: createHash('sha256').update(raw).digest('hex'),
            matchers: []
          }
        ],
        response: { status: 200 }
      };
    }
  })
  // Automatic webhooks route by target subscription.
  .routingMatchers(async () => [])
  .build();

let text = z
  .union([z.string(), z.number()])
  .nullish()
  .transform(value => (value === null || value === undefined ? null : String(value)));
let amount = z.coerce.number().nullish();
let output = {
  text: z.string().nullable(),
  amount: z.number().nullable()
};
let person = {
  firstName: output.text,
  lastName: output.text,
  email: output.text
};
let mapPerson = (data: Record<string, unknown>) => ({
  firstName: text.parse(data.first_name),
  lastName: text.parse(data.last_name),
  email: text.parse(data.email ?? data.primary_email)
});
let toAmount = (value: unknown) => {
  let parsed = amount.safeParse(value);
  return parsed.success ? (parsed.data ?? null) : null;
};

export let transactionSucceeded = SlateTrigger.create(spec, {
  key: 'transaction_succeeded',
  name: 'Donation or Payment Succeeded',
  description: 'Fires when a donation or other transaction succeeds.'
})
  .triggerGroup(events)
  .input(eventSchema)
  .output(
    z.object({
      transactionId: z.string(),
      campaignId: output.text,
      planId: output.text,
      ...person,
      amount: output.amount,
      donated: output.amount,
      currency: output.text,
      status: output.text,
      paymentMethod: output.text,
      transactedAt: output.text
    })
  )
  .matches(payload => eventSchema.safeParse(payload).data?.event === 'transaction.succeeded')
  .map(async ({ input: { event, data } }) => ({
    type: event,
    id: String(data.id),
    output: {
      transactionId: String(data.id),
      campaignId: text.parse(data.campaign_id),
      planId: text.parse(data.plan_id),
      ...mapPerson(data),
      amount: toAmount(data.amount),
      donated: toAmount(data.donated),
      currency: text.parse(data.currency),
      status: text.parse(data.status),
      paymentMethod: text.parse(data.payment_method),
      transactedAt: text.parse(data.transacted_at)
    }
  }))
  .build();

export let contactCreated = SlateTrigger.create(spec, {
  key: 'contact_created',
  name: 'Contact Created',
  description: 'Fires when a new supporter contact is created.'
})
  .triggerGroup(events)
  .input(eventSchema)
  .output(
    z.object({ contactId: z.string(), ...person, phone: output.text, createdAt: output.text })
  )
  .matches(payload => eventSchema.safeParse(payload).data?.event === 'contact.created')
  .map(async ({ input: { event, data } }) => ({
    type: event,
    id: String(data.id),
    output: {
      contactId: String(data.id),
      ...mapPerson(data),
      phone: text.parse(data.primary_phone),
      createdAt: text.parse(data.created_at)
    }
  }))
  .build();

export let ticketCreated = SlateTrigger.create(spec, {
  key: 'ticket_created',
  name: 'Ticket Purchased',
  description: 'Fires when a supporter gets an event ticket.'
})
  .triggerGroup(events)
  .input(eventSchema)
  .output(
    z.object({
      ticketId: z.string(),
      transactionId: output.text,
      ...person,
      title: output.text,
      price: output.amount,
      createdAt: output.text
    })
  )
  .matches(payload => eventSchema.safeParse(payload).data?.event === 'ticket.created')
  .map(async ({ input: { event, data } }) => ({
    type: event,
    id: String(data.id),
    output: {
      ticketId: String(data.id),
      transactionId: text.parse(data.transaction_id),
      ...mapPerson(data),
      title: text.parse(data.title),
      price: toAmount(data.price),
      createdAt: text.parse(data.created_at)
    }
  }))
  .build();

export let refundCreated = SlateTrigger.create(spec, {
  key: 'refund_created',
  name: 'Refund Created',
  description: 'Fires when a refund is processed.'
})
  .triggerGroup(events)
  .input(eventSchema)
  .output(
    z.object({
      refundId: z.string(),
      transactionId: output.text,
      amount: output.amount,
      status: output.text,
      reason: output.text,
      createdAt: output.text
    })
  )
  .matches(payload => eventSchema.safeParse(payload).data?.event === 'refund.created')
  .map(async ({ input: { event, data } }) => ({
    type: event,
    id: String(data.id),
    output: {
      refundId: String(data.id),
      transactionId: text.parse(data.transaction_id),
      amount: toAmount(data.amount),
      status: text.parse(data.status),
      reason: text.parse(data.reason),
      createdAt: text.parse(data.created_at)
    }
  }))
  .build();

export let recurringPlanChanged = SlateTrigger.create(spec, {
  key: 'recurring_plan_changed',
  name: 'Recurring Plan Changed',
  description:
    'Fires when a recurring giving plan is created, updated, canceled, paused, resumed, or has a failed payment.'
})
  .triggerGroup(events)
  .input(eventSchema)
  .output(
    z.object({
      planId: z.string(),
      change: z.string().describe('created, updated, canceled, failed, paused, or resumed'),
      ...person,
      frequency: output.text,
      status: output.text,
      amount: output.amount,
      nextBillDate: output.text
    })
  )
  .matches(payload => !!eventSchema.safeParse(payload).data?.event.startsWith('plan.'))
  .map(async ({ input: { event, data } }) => ({
    type: event,
    id: `${data.id}:${event}`,
    output: {
      planId: String(data.id),
      change: event.slice('plan.'.length),
      ...mapPerson(data),
      frequency: text.parse(data.frequency),
      status: text.parse(data.status),
      amount: toAmount(data.amount),
      nextBillDate: text.parse(data.next_bill_date)
    }
  }))
  .build();
