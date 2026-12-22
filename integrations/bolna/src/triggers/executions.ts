import {
  createApiServiceError,
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const HOUR = 3_600_000;
const MAX_AGENTS = 200;
const MAX_PAGES = 300;
const PAGE_SIZE = 50;
const MAX_SEEN = 6_000;
const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const terminal = z.enum([
  'completed',
  'no-answer',
  'busy',
  'failed',
  'canceled',
  'stopped',
  'error',
  'balance-low'
]);
const datetime = z.iso.datetime({ offset: true });
const ms = z.number().int().nonnegative();
const account = z.object({ id });
const agents = z.array(account);
const stateSchema = z
  .object({
    accountId: id,
    startedAt: ms,
    through: ms,
    seen: z.array(seenEntrySchema).max(MAX_SEEN)
  })
  .refine(value => value.through >= value.startedAt);
const page = z.object({
  page_number: z.number().int().positive(),
  has_more: z.boolean(),
  data: z
    .array(
      z.object({
        id,
        agent_id: id,
        agent_version_id: id.nullish(),
        batch_id: id.nullish(),
        status: z.string(),
        created_at: datetime,
        updated_at: datetime.nullish(),
        termination_reason: z.string().nullish()
      })
    )
    .max(PAGE_SIZE)
});
const output = z.object({
  executionId: id,
  agentId: id,
  agentVersionId: id.optional(),
  batchId: id.optional(),
  status: terminal,
  createdAt: datetime,
  updatedAt: datetime,
  terminationReason: z.string().optional()
});
type Event = z.infer<typeof output>;
const eventType = (status: Event['status']) =>
  status === 'completed' ? 'execution.completed' : 'execution.unsuccessful';
const eventId = (row: Event) => `${eventType(row.status)}:${row.executionId}`;
const sourceError = (message: string) =>
  createApiServiceError(message, { reason: 'bolna_execution_poll_invalid' });
const accountIdFor = async (client: Client) =>
  parseWithServiceError(
    account,
    await client.getUserInfo(),
    'Bolna returned an invalid account ID.'
  ).id;

export const executionEvents = triggerGroup(spec, {
  key: 'call_executions',
  name: 'Call Executions',
  eventSchema: output
})
  .routingMatchers(async ctx => [
    { accountId: await accountIdFor(new Client(ctx.auth.token)) }
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid Bolna execution checkpoint.'
            );
      const client = new Client(ctx.auth.token);
      const accountId = await accountIdFor(client);
      const now = Date.now();
      if (!state || state.accountId !== accountId) {
        return {
          events: [],
          updatedState: { accountId, startedAt: now, through: now, seen: [] }
        };
      }
      const end = Math.min(now, state.through + HOUR);
      if (end <= state.through) return { events: [] };
      // Bolna filters on creation, not the last update. Revisit recent calls for late outcomes.
      const floor = Math.max(0, state.through - 2 * HOUR);
      const from = new Date(floor).toISOString();
      const to = new Date(end).toISOString();
      const eligible = parseWithServiceError(
        agents,
        await client.listAgents(),
        'Bolna returned an invalid agent list.'
      );
      const agentIds = new Set(eligible.map(agent => agent.id));
      if (agentIds.size > MAX_AGENTS)
        throw sourceError('Bolna agent discovery exceeded the polling limit.');
      const seen = new Map(state.seen.map(entry => [entry.key, entry]));
      const events: { payload: Event; idempotencyKey: string }[] = [];
      let calls = 0;
      for (const agentId of agentIds) {
        for (let pageNumber = 1; ; pageNumber++) {
          if (++calls > MAX_PAGES)
            throw sourceError('Bolna execution history exceeded the polling page limit.');
          const batch = parseWithServiceError(
            page,
            await client.listAgentExecutions(agentId, {
              pageNumber,
              pageSize: PAGE_SIZE,
              from,
              to
            }),
            'Bolna returned an invalid execution page.'
          );
          if (batch.page_number !== pageNumber)
            throw sourceError('Bolna returned the wrong execution page.');
          for (const row of batch.data) {
            if (row.agent_id !== agentId)
              throw sourceError('Bolna returned an execution for a different agent.');
            const status = terminal.safeParse(row.status);
            if (!status.success || !row.updated_at) continue;
            const created = Date.parse(row.created_at);
            const updated = Date.parse(row.updated_at);
            if (
              created < floor ||
              created >= end ||
              updated < state.startedAt ||
              updated >= end
            )
              continue;
            const payload = {
              executionId: row.id,
              agentId,
              agentVersionId: row.agent_version_id ?? undefined,
              batchId: row.batch_id ?? undefined,
              status: status.data,
              createdAt: row.created_at,
              updatedAt: row.updated_at,
              terminationReason: row.termination_reason ?? undefined
            };
            const idempotencyKey = eventId(payload);
            const key = seenEntryKey(idempotencyKey);
            if (seen.has(key)) continue;
            seen.set(key, { key, at: created });
            events.push({ payload, idempotencyKey });
          }
          if (!batch.has_more) break;
        }
      }
      return {
        events,
        updatedState: {
          accountId,
          startedAt: state.startedAt,
          through: end,
          seen: pruneSeenEntries(seen.values(), {
            cutoff: Math.max(0, end - 2 * HOUR),
            maxEntries: MAX_SEEN,
            onOverflow: () => {
              throw sourceError('Bolna execution history exceeded the deduplication limit.');
            }
          })
        }
      };
    }
  })
  .build();

function executionTrigger(
  key: string,
  name: string,
  description: string,
  type: ReturnType<typeof eventType>
) {
  return SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(executionEvents)
    .input(output)
    .output(output)
    .eventAttributes(['executionId', 'agentId', 'agentVersionId', 'batchId', 'status'])
    .matches(payload => {
      const parsed = output.safeParse(payload);
      return parsed.success && eventType(parsed.data.status) === type;
    })
    .map(async ({ input }) => ({ type, id: eventId(input), output: input }))
    .build();
}

export const executionCompleted = executionTrigger(
  'execution_completed',
  'Execution Completed',
  'A Bolna call finished processing.',
  'execution.completed'
);
export const executionUnsuccessful = executionTrigger(
  'execution_unsuccessful',
  'Unsuccessful Execution',
  'A Bolna call reached a terminal status other than completed.',
  'execution.unsuccessful'
);
