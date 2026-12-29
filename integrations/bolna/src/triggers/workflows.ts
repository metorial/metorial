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
const PAGE_SIZE = 100;
const MAX_CAMPAIGNS = 40;
const MAX_REQUESTS = 60;
const MAX_SEEN = 5_000;
const id = z.uuid();
const at = z.iso.datetime({ offset: true });
const ms = z.number().int().nonnegative();
const account = z.object({ id: z.string().min(1) });
const stateSchema = z
  .object({
    accountId: z.string().min(1),
    startedAt: ms,
    through: ms,
    seen: z.array(seenEntrySchema).max(MAX_SEEN)
  })
  .refine(value => value.through >= value.startedAt);
const campaign = z.object({
  id,
  workflow_id: id,
  workflow_version: z.number().int().nullish(),
  kind: z.string(),
  status: z.string(),
  updated_at: at.nullish()
});
const row = z.object({
  id: z.string().min(1).max(512),
  campaign_id: id,
  status: z.string(),
  outcome: z.enum(['success', 'failure', 'neutral']).nullish(),
  termination_reason: z.string().nullish(),
  updated_at: at.nullish()
});
const makePage = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item).max(PAGE_SIZE), total: ms, offset: ms.optional() });
const campaigns = makePage(campaign);
const executions = makePage(row);
const terminal = z.enum(['completed', 'failed', 'cancelled', 'aborted']);
const output = z.object({
  executionId: row.shape.id,
  campaignId: id,
  workflowId: id,
  workflowVersion: z.number().int().optional(),
  status: terminal,
  outcome: row.shape.outcome,
  terminationReason: z.string().optional(),
  updatedAt: at
});
type Event = z.infer<typeof output>;
const eventType = (status: Event['status']) =>
  status === 'completed' ? 'workflow_execution.completed' : 'workflow_execution.interrupted';
const eventId = (row: Event) => `${eventType(row.status)}:${row.executionId}`;
const sourceError = (message: string) =>
  createApiServiceError(message, { reason: 'bolna_workflow_poll_invalid' });
const principal = async (client: Client) =>
  parseWithServiceError(
    account,
    await client.getUserInfo(),
    'Bolna returned an invalid account ID.'
  ).id;
function nextOffset(
  input: { items: unknown[]; total: number; offset?: number },
  offset: number
) {
  if (input.offset !== undefined && input.offset !== offset)
    throw sourceError('Bolna returned the wrong workflow page.');
  const next = offset + input.items.length;
  if (next >= input.total) return null;
  if (next <= offset) throw sourceError('Bolna workflow pagination did not advance.');
  return next;
}

export const workflowEvents = triggerGroup(spec, {
  key: 'workflow_executions',
  name: 'Workflow Executions',
  eventSchema: output
})
  .routingMatchers(async ctx => [{ accountId: await principal(new Client(ctx.auth.token)) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid Bolna workflow checkpoint.'
            );
      const client = new Client(ctx.auth.token);
      const accountId = await principal(client);
      const now = Date.now();
      if (!state || state.accountId !== accountId) {
        return {
          events: [],
          updatedState: { accountId, startedAt: now, through: now, seen: [] }
        };
      }
      const end = Math.min(now, state.through + HOUR);
      if (end <= state.through) return { events: [] };
      const floor = Math.max(state.startedAt, state.through - HOUR);
      let requests = 0;
      const count = () => {
        if (++requests > MAX_REQUESTS)
          throw sourceError('Bolna workflows exceeded the polling page limit.');
      };
      const watched = new Map<string, z.infer<typeof campaign>>();
      for (let offset: number | null = 0; offset !== null; ) {
        count();
        const page = parseWithServiceError(
          campaigns,
          await client.listWorkflowCampaigns(offset, PAGE_SIZE),
          'Bolna returned an invalid workflow campaign page.'
        );
        for (const found of page.items) {
          if (found.status === 'draft') continue;
          if (
            found.kind === 'batch' &&
            (found.status === 'completed' || found.status === 'aborted') &&
            found.updated_at &&
            Date.parse(found.updated_at) < floor
          )
            continue;
          watched.set(found.id, found);
          if (watched.size > MAX_CAMPAIGNS)
            throw sourceError('Bolna workflow discovery exceeded the campaign limit.');
        }
        offset = nextOffset(page, offset);
      }
      const seen = new Map(state.seen.map(entry => [entry.key, entry]));
      const events: { payload: Event; idempotencyKey: string }[] = [];
      for (const found of watched.values()) {
        for (let offset: number | null = 0; offset !== null; ) {
          count();
          const page = parseWithServiceError(
            executions,
            await client.listWorkflowExecutions(found.id, offset, PAGE_SIZE),
            'Bolna returned an invalid workflow execution page.'
          );
          const next = nextOffset(page, offset);
          let foundOlder = false;
          for (const row of page.items) {
            if (row.campaign_id !== found.id)
              throw sourceError('Bolna returned an execution for a different campaign.');
            // Only id, campaign_id and status are guaranteed; without a timestamp it cannot be windowed.
            if (!row.updated_at) continue;
            const updated = Date.parse(row.updated_at);
            if (updated < floor) {
              foundOlder = true;
              continue;
            }
            const status = terminal.safeParse(row.status);
            if (updated >= end || !status.success) continue;
            const payload = {
              executionId: row.id,
              campaignId: found.id,
              workflowId: found.workflow_id,
              workflowVersion: found.workflow_version ?? undefined,
              status: status.data,
              outcome: row.outcome ?? null,
              terminationReason: row.termination_reason ?? undefined,
              updatedAt: row.updated_at
            };
            const idempotencyKey = eventId(payload);
            const key = seenEntryKey(idempotencyKey);
            if (seen.has(key)) continue;
            seen.set(key, { key, at: updated });
            events.push({ payload, idempotencyKey });
          }
          offset = foundOlder ? null : next;
        }
      }
      return {
        events,
        updatedState: {
          accountId,
          startedAt: state.startedAt,
          through: end,
          seen: pruneSeenEntries(seen.values(), {
            cutoff: Math.max(state.startedAt, end - HOUR),
            maxEntries: MAX_SEEN,
            onOverflow: () => {
              throw sourceError('Bolna workflows exceeded the deduplication limit.');
            }
          })
        }
      };
    }
  })
  .build();

function workflowTrigger(
  type: ReturnType<typeof eventType>,
  key: string,
  name: string,
  description: string
) {
  return SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(workflowEvents)
    .input(output)
    .output(output)
    .eventAttributes(['executionId', 'campaignId', 'workflowId', 'status', 'outcome'])
    .matches(payload => {
      const parsed = output.safeParse(payload);
      return parsed.success && eventType(parsed.data.status) === type;
    })
    .map(async ({ input }) => ({ type, id: eventId(input), output: input }))
    .build();
}

export const workflowCompleted = workflowTrigger(
  'workflow_execution.completed',
  'workflow_execution_completed',
  'Workflow Execution Completed',
  'A Bolna workflow execution reached an end node; its outcome can be success, failure, or neutral.'
);
export const workflowInterrupted = workflowTrigger(
  'workflow_execution.interrupted',
  'workflow_execution_interrupted',
  'Workflow Execution Interrupted',
  'A Bolna workflow execution failed, was cancelled, or was aborted without reaching an end node.'
);
