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

const hooks = [
  { target: 'Project', event: 'create' },
  { target: 'Project', event: 'update' },
  { target: 'Deal', event: 'create' },
  { target: 'Deal', event: 'update' }
] as const;
const text = z.string().nullish();
const reference = z.object({ id: z.number(), name: text }).nullish();
const record = z.object({
  id: z.number(),
  name: text,
  active: z.boolean().nullish(),
  identifier: text,
  status: text,
  money: z.union([z.number(), z.string()]).nullish(),
  currency: text,
  customer: reference,
  company: reference,
  closed_on: text,
  created_at: text,
  updated_at: text
});
const eventSchema = z.object({
  eventId: z.string(),
  target: z.enum(['Project', 'Deal']),
  action: z.enum(['create', 'update']),
  record
});
const registration = z.object({
  domain: z.string(),
  secret: z.string().min(32),
  webhookIds: z.array(z.number().int())
});
const created = z.object({ id: z.number().int() });
const targetId = (domain: string) => `moco:${domain.trim().toLowerCase()}`;

const exists = async (client: Client, id: number) => {
  for (let page = 1; page <= 20; page++) {
    const list = parseWithServiceError(
      z.array(created),
      await client.listWebhooks(page),
      'MOCO returned an invalid webhook list.'
    );
    if (list.some(hook => hook.id === id)) return true;
    if (list.length < 100) return false;
  }
  return true;
};

const removeHooks = async (client: Client, ids: number[]) => {
  for (const id of ids) {
    try {
      await client.deleteWebhook(id);
    } catch (error) {
      if (getUpstreamErrorStatus(error) !== 404 || (await exists(client, id))) throw error;
    }
  }
};

export const accountRecords = triggerGroup(spec, {
  key: 'account_records',
  name: 'Projects and Deals',
  description: 'Projects and deals created or updated anywhere in the MOCO account.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null) {
          throw createApiServiceError('Invalid MOCO target page token.');
        }
        return {
          targets: [
            {
              name: `${ctx.auth.domain}.mocoapp.com`,
              webhookTargetIdentifier: targetId(ctx.auth.domain),
              webhookTargetPayload: {},
              metadata: {},
              targetOwnership: 'multi_user' as const
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        if (ctx.input.webhookTargetIdentifier !== targetId(ctx.auth.domain)) {
          throw createApiServiceError('The MOCO account changed.');
        }
        const client = new Client(ctx.auth);
        const secret = randomBytes(32).toString('hex');
        const url = new URL(ctx.input.webhookUrl);
        url.searchParams.set('token', secret);
        const webhookIds: number[] = [];
        try {
          for (const hook of hooks) {
            const result = parseWithServiceError(
              created,
              await client.createWebhook({ ...hook, hook: url.href }),
              'MOCO did not confirm the new webhook.'
            );
            webhookIds.push(result.id);
          }
        } catch (error) {
          await removeHooks(client, webhookIds);
          throw error;
        }
        return {
          webhookRegistrationIdentifier: webhookIds.join(','),
          webhookRegistrationPayload: { domain: ctx.auth.domain, secret, webhookIds }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved MOCO webhook registration.'
        );
        if (targetId(saved.domain) !== targetId(ctx.auth.domain)) {
          throw createApiServiceError('The MOCO account changed.');
        }
        await removeHooks(new Client(ctx.auth), saved.webhookIds);
      }
    },
    process: async ctx => {
      const reject = (reason: string, status: number) =>
        skipWebhook(`moco_webhook_${reason}`, { status });
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST') return reject('method_invalid', 405);
      const token = new URL(request.url).searchParams.get('token');
      if (!timingSafeStringEqual(saved.data.secret, token)) {
        return reject('token_invalid', 401);
      }
      const kind = eventSchema.pick({ target: true, action: true }).safeParse({
        target: request.headers.get('x-moco-target'),
        action: request.headers.get('x-moco-event')
      });
      // MOCO disables a webhook after repeated non-success responses.
      if (!kind.success) return reject('event_unsupported', 200);
      const raw = await request.text();
      let body: unknown;
      try {
        body = JSON.parse(raw);
      } catch {
        return reject('body_invalid', 400);
      }
      const parsed = record.safeParse(body);
      if (!parsed.success) return reject('body_unrecognized', 200);
      const stamp =
        request.headers.get('x-moco-timestamp') ??
        createHash('sha256').update(raw).digest('hex');
      const eventId = `${saved.data.domain}:${kind.data.target}:${kind.data.action}:${parsed.data.id}:${stamp}`;
      return {
        events: [
          {
            payload: { eventId, ...kind.data, record: parsed.data },
            matchers: [],
            idempotencyKey: eventId
          }
        ],
        response: { status: 200 }
      };
    }
  })
  // Automatic webhooks route by target subscription.
  .routingMatchers(async () => [])
  .build();

const projectOutput = z.object({
  projectId: z.number(),
  action: z.enum(['create', 'update']),
  name: z.string().nullable(),
  active: z.boolean().nullable(),
  projectNumber: z.string().nullable(),
  customerId: z.number().nullable(),
  customerName: z.string().nullable(),
  updatedAt: z.string().nullable()
});

export const accountProjectChanged = SlateTrigger.create(spec, {
  key: 'account_project_changed',
  name: 'Project Created or Updated',
  description: 'Any project in the account was created or updated.'
})
  .triggerGroup(accountRecords)
  .input(eventSchema)
  .output(projectOutput)
  .eventAttributes(['projectId', 'action'])
  .matches(payload => {
    const parsed = eventSchema.safeParse(payload);
    return parsed.success && parsed.data.target === 'Project';
  })
  .map(async ({ input: { eventId, action, record } }) => ({
    type: `project.${action === 'create' ? 'created' : 'updated'}`,
    id: eventId,
    output: {
      projectId: record.id,
      action,
      name: record.name ?? null,
      active: record.active ?? null,
      projectNumber: record.identifier ?? null,
      customerId: record.customer?.id ?? null,
      customerName: record.customer?.name ?? null,
      updatedAt: record.updated_at ?? null
    }
  }))
  .build();

const dealOutput = z.object({
  dealId: z.number(),
  action: z.enum(['create', 'update']),
  name: z.string().nullable(),
  status: z.string().nullable(),
  value: z.number().nullable(),
  currency: z.string().nullable(),
  companyId: z.number().nullable(),
  companyName: z.string().nullable(),
  closedOn: z.string().nullable(),
  updatedAt: z.string().nullable()
});

export const dealChanged = SlateTrigger.create(spec, {
  key: 'deal_changed',
  name: 'Deal Created or Updated',
  description: 'A deal was created or updated, including won and lost status changes.'
})
  .triggerGroup(accountRecords)
  .input(eventSchema)
  .output(dealOutput)
  .eventAttributes(['dealId', 'action', 'status'])
  .matches(payload => {
    const parsed = eventSchema.safeParse(payload);
    return parsed.success && parsed.data.target === 'Deal';
  })
  .map(async ({ input: { eventId, action, record } }) => {
    const value = Number(record.money ?? Number.NaN);
    const company = record.company ?? record.customer;
    return {
      type: `deal.${action === 'create' ? 'created' : 'updated'}`,
      id: eventId,
      output: {
        dealId: record.id,
        action,
        name: record.name ?? null,
        status: record.status ?? null,
        value: Number.isFinite(value) ? value : null,
        currency: record.currency ?? null,
        companyId: company?.id ?? null,
        companyName: company?.name ?? null,
        closedOn: record.closed_on ?? null,
        updatedAt: record.updated_at ?? null
      }
    };
  })
  .build();
