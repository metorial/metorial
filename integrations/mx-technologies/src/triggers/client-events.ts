import { createHash, randomBytes } from 'node:crypto';
import {
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { spec } from '../spec';

const userConfig = z.object({
  clientId: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .regex(/^[^:\r\n]+$/)
    .describe('MX Client Dashboard client ID.'),
  environment: z
    .enum(['production', 'development'])
    .describe('The MX environment where the webhooks are configured.')
});
const fullConfig = userConfig.extend({ password: z.string().regex(/^[a-f0-9]{64}$/) });
const username = 'mx-webhook';
const matcher = ({ clientId, environment }: z.infer<typeof userConfig>) => ({
  clientId,
  environment
});
const lifecycle = [
  'account',
  'category',
  'holding',
  'insight',
  'member',
  'transaction',
  'user'
] as const;
const completions = [
  'AGGREGATION',
  'BALANCE',
  'HISTORY',
  'STATEMENT',
  'VERIFICATION'
] as const;
const lifecycleAction = z.enum(['created', 'updated', 'deleted']);
const completionType = z.enum(completions);
const text = z.string().min(1);
const epoch = z.number().int().nonnegative();
const count = z.number().int().nonnegative();
const webhookTime = z.union([epoch, text]);
const toEpoch = (value: string | number | null | undefined) => {
  if (typeof value === 'number') return value;
  if (typeof value !== 'string') return null;
  let seconds = /^\d+$/.test(value) ? Number(value) : Math.floor(Date.parse(value) / 1_000);
  return Number.isSafeInteger(seconds) && seconds >= 0 ? seconds : null;
};
const resource = z.object({
  guid: text,
  user_guid: text.nullish(),
  member_guid: text.nullish(),
  account_guid: text.nullish(),
  revision: count.nullish(),
  created_at: webhookTime.nullish(),
  updated_at: webhookTime.nullish(),
  deleted_at: webhookTime.nullish(),
  status: text.nullish(),
  connection_status: text.nullish(),
  parent_guid: text.nullish(),
  amount: z.number().nullish(),
  currency_code: text.nullish(),
  symbol: text.nullish(),
  template: text.nullish()
});
const completion = z.object({
  type: completionType,
  action: z.literal('member_data_updated'),
  member_guid: text,
  user_guid: text,
  completed_at: epoch,
  job_guid: text.nullish(),
  transactions_created_count: count.nullish(),
  transactions_updated_count: count.nullish(),
  statements_created_count: count.nullish(),
  accounts: z.union([z.array(text), text]).nullish()
});
const output = z.object({
  action: z.union([lifecycleAction, z.literal('completed')]),
  resourceGuid: text,
  userGuid: text.nullable(),
  memberGuid: text.nullable(),
  accountGuid: text.nullable(),
  jobGuid: text.nullable().optional(),
  revision: count.nullable().optional(),
  occurredAt: epoch.nullable(),
  status: text.nullable().optional(),
  parentGuid: text.nullable().optional(),
  amount: z.number().nullable().optional(),
  currencyCode: text.nullable().optional(),
  symbol: text.nullable().optional(),
  template: text.nullable().optional(),
  transactionsCreated: count.nullable().optional(),
  transactionsUpdated: count.nullable().optional(),
  statementsCreated: count.nullable().optional(),
  accountGuids: z.array(text).optional()
});
const family = z.enum([
  ...lifecycle,
  'aggregation',
  'balance',
  'history',
  'statement',
  'verification'
]);
const eventSchema = z.object({ family, id: text, output });
type Event = z.infer<typeof eventSchema>;
type Family = z.infer<typeof family>;
const envelope = z.object({ action: text, type: text.nullish() }).passthrough();

export let clientEvents = triggerGroup(spec, {
  key: 'client_events',
  name: 'Client Events',
  description: 'Watch MX lifecycle changes and completed financial data jobs.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: userConfig,
      fullConfigSchema: fullConfig,
      setup: async ctx => {
        let password = randomBytes(32).toString('hex');
        return {
          webhookSetupDocument: [
            'Enter the MX client ID and environment, then finish this setup before saving or testing the URL in MX.',
            'In the MX Client Dashboard, go to Developers → Webhooks. Configure the Accounts, Categories, Holdings, Insights, Members, Transactions, Users, Aggregation, Balance, History, Statement and Verification topics you need. If a topic is unavailable, request it from MX Support.',
            `Use this HTTPS URL: \`${ctx.input.webhookUrl}\`. Choose HTTP Basic Authorization with username \`${username}\` and password \`${password}\`. These credentials are for delivery only; do not enter your MX API key. Use these same delivery credentials for each selected topic in this client and environment.`
          ].join('\n\n'),
          partialWebhookRegistrationPayload: { password }
        };
      },
      finish: async ctx => ({
        webhookRegistrationPayload: parseWithServiceError(
          fullConfig,
          {
            ...ctx.input.userWebhookRegistrationPayload,
            password: ctx.input.partialWebhookRegistrationPayload?.password
          },
          'Provide the MX client ID and environment to finish webhook setup.'
        )
      })
    },
    process: async ctx => {
      let saved = fullConfig.safeParse(ctx.input.webhookRegistrationPayload);
      let req = ctx.input.request;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn(`mx_technologies_webhook_${reason}`);
        return skipWebhook(`mx_technologies_webhook_${reason}`, { status, headers, body: '' });
      };
      if (!saved.success) return skip('registration_invalid', 500);
      if (req.method !== 'POST') return skip('method_not_allowed', 405, { Allow: 'POST' });
      let auth = /^Basic ([A-Za-z0-9+/]+={0,2})$/i.exec(
        req.headers.get('authorization') ?? ''
      );
      let expected = Buffer.from(`${username}:${saved.data.password}`).toString('base64');
      if (!auth || !timingSafeStringEqual(expected, auth[1]))
        return skip('credentials_invalid', 401);

      let raw: string;
      let value: unknown;
      try {
        raw = new TextDecoder('utf-8', { fatal: true }).decode(await req.arrayBuffer());
        value = JSON.parse(raw);
      } catch {
        return skip('body_invalid', 400);
      }
      let body = envelope.safeParse(value);
      if (!body.success) return skip('envelope_invalid', 400);
      let event: Event;
      if (completionType.safeParse(body.data.type).success) {
        let parsed = completion.safeParse(body.data);
        if (!parsed.success) return skip('envelope_invalid', 400);
        let item = parsed.data;
        let kind = item.type.toLowerCase() as Family;
        event = {
          family: kind,
          id: JSON.stringify([kind, item.member_guid, item.job_guid ?? item.completed_at]),
          output: {
            action: 'completed',
            resourceGuid: item.member_guid,
            userGuid: item.user_guid,
            memberGuid: item.member_guid,
            accountGuid: null,
            jobGuid: item.job_guid ?? null,
            occurredAt: item.completed_at,
            transactionsCreated: item.transactions_created_count ?? null,
            transactionsUpdated: item.transactions_updated_count ?? null,
            statementsCreated: item.statements_created_count ?? null,
            accountGuids:
              typeof item.accounts === 'string' ? [item.accounts] : (item.accounts ?? [])
          }
        };
      } else {
        let kinds = lifecycle.filter(key => Object.hasOwn(body.data, key));
        if (!kinds.length) return skip('event_unsupported', 200);
        let kind = kinds[0];
        let action = lifecycleAction.safeParse(body.data.action);
        if (!action.success) return skip('event_unsupported', 200);
        if (!kind || kinds.length !== 1) return skip('envelope_invalid', 400);
        let parsed = resource.safeParse(body.data[kind]);
        if (!parsed.success) return skip('envelope_invalid', 400);
        let item = parsed.data;
        let revision = item.revision ?? createHash('sha256').update(raw).digest('hex');
        event = {
          family: kind,
          id: JSON.stringify([kind, action.data, item.guid, revision]),
          output: {
            action: action.data,
            resourceGuid: item.guid,
            userGuid: kind === 'user' ? item.guid : (item.user_guid ?? null),
            memberGuid: kind === 'member' ? item.guid : (item.member_guid ?? null),
            accountGuid: kind === 'account' ? item.guid : (item.account_guid ?? null),
            revision: item.revision ?? null,
            occurredAt: toEpoch(
              action.data === 'created'
                ? (item.created_at ?? item.updated_at)
                : action.data === 'deleted'
                  ? (item.deleted_at ?? item.updated_at)
                  : item.updated_at
            ),
            status: item.status ?? item.connection_status ?? null,
            parentGuid: item.parent_guid ?? null,
            amount: item.amount ?? null,
            currencyCode: item.currency_code ?? null,
            symbol: item.symbol ?? null,
            template: item.template ?? null
          }
        };
      }
      // These MX payloads have no client ID or signed timestamp. The distinct Basic credential binds
      // the delivery to the saved client/environment; the event ID handles documented retries.
      return {
        events: [
          { payload: event, matchers: [matcher(saved.data)], idempotencyKey: event.id }
        ],
        response: { status: 204, body: null }
      };
    }
  })
  .routingMatchers(async ctx => {
    let decoded = Buffer.from(ctx.auth.token ?? '', 'base64').toString('utf8');
    let separator = decoded.indexOf(':');
    if (separator <= 0) return [];
    return [
      matcher({ clientId: decoded.slice(0, separator), environment: ctx.config.environment })
    ];
  })
  .build();

const eventTrigger = (kind: Family, key: string, name: string, description: string) => {
  const input = eventSchema.extend({ family: z.literal(kind) });
  return SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(clientEvents)
    .input(input)
    .output(output)
    .eventAttributes(['action', 'resourceGuid', 'userGuid', 'memberGuid', 'accountGuid'])
    .matches(payload => input.safeParse(payload).success)
    .map(async ({ input: event }) => ({
      type: `${event.family}.${event.output.action}`,
      id: event.id,
      output: event.output
    }))
    .build();
};

export let clientTriggers = [
  eventTrigger(
    'account',
    'account_changed',
    'Account Changed',
    'Runs when an MX account is created, updated, or deleted.'
  ),
  eventTrigger(
    'category',
    'category_changed',
    'Category Changed',
    'Runs when an MX category is created, updated, or deleted.'
  ),
  eventTrigger(
    'holding',
    'holding_changed',
    'Holding Changed',
    'Runs when an MX holding is created, updated, or deleted.'
  ),
  eventTrigger(
    'insight',
    'insight_changed',
    'Insight Changed',
    'Runs when an MX insight is created, updated, or deleted.'
  ),
  eventTrigger(
    'member',
    'member_changed',
    'Member Changed',
    'Runs when an MX member is created, updated, or deleted.'
  ),
  eventTrigger(
    'transaction',
    'transaction_changed',
    'Transaction Changed',
    'Runs when an MX transaction is created, updated, or deleted.'
  ),
  eventTrigger(
    'user',
    'user_changed',
    'User Changed',
    'Runs when an MX user is created, updated, or deleted.'
  ),
  eventTrigger(
    'aggregation',
    'aggregation_completed',
    'Aggregation Completed',
    'Runs when MX makes newly aggregated member data available.'
  ),
  eventTrigger(
    'balance',
    'balance_completed',
    'Balance Fetch Completed',
    'Runs when an MX balance fetch completes.'
  ),
  eventTrigger(
    'history',
    'history_completed',
    'History Fetch Completed',
    'Runs when an MX transaction history fetch completes.'
  ),
  eventTrigger(
    'statement',
    'statement_completed',
    'Statement Fetch Completed',
    'Runs when an MX statement fetch completes.'
  ),
  eventTrigger(
    'verification',
    'verification_completed',
    'Verification Completed',
    'Runs when MX successfully verifies a member.'
  )
];
