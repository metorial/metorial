import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const requestBudget = 500;
const lookback = 24 * 60 * 60 * 1000;
const id = z.string().min(1);
const epoch = z.number().int().nonnegative();
const endStatuses = z.enum([
  'completed',
  'no-answer',
  'busy',
  'failed',
  'canceled',
  'user-canceled',
  'hangup_on_voicemail',
  'left_voicemail',
  'spam'
]);
const pagination = z.object({
  total_records: epoch,
  limit: z.number().int().positive(),
  offset: epoch
});
const agent = z.object({ model_id: id });
const agentsPage = z.object({
  response: z.object({ pagination, assistants: z.union([z.array(agent), agent]).nullish() })
});
const row = z.object({
  call_id: id,
  model_id: id.nullish(),
  call_status: z.string().nullish(),
  start_time: z.union([epoch, z.string().regex(/^\d{1,15}$/)]).nullish(),
  duration: z.number().nonnegative().nullish(),
  end_call_reason: z.string().nullish(),
  error_message: z.string().nullish(),
  type_of_call: z.string().nullish()
});
const callsPage = z.object({
  response: z.object({ pagination, calls: z.array(row).nullish() })
});
const output = z.object({
  callId: id,
  agentId: id,
  status: endStatuses,
  startedAt: z.iso.datetime(),
  durationSeconds: z.number().optional(),
  endReason: z.string().optional(),
  failureDetail: z.string().optional(),
  direction: z.string().optional()
});
const state = z.object({
  credentialScope: id,
  activatedAt: epoch,
  lastScanAt: epoch,
  seen: z.array(z.object({ callId: id, startedAt: epoch })),
  nextAgentId: id.optional()
});
const scope = (token: string, baseUrl = 'https://api.synthflow.ai/v2') =>
  createHash('sha256').update(`${baseUrl}\0${token}`).digest('base64url');
const error = (message: string) =>
  createApiServiceError(message, { reason: 'synthflow_polling_error' });

const nextOffset = (page: z.infer<typeof pagination>, offset: number, count: number) => {
  if (page.offset !== offset || count > page.limit) {
    throw error('Synthflow returned inconsistent pagination.');
  }
  if (offset + count >= page.total_records) return null;
  if (count === 0) throw error('Synthflow returned an empty page before the end of the list.');
  return offset + count;
};

export const callEvents = triggerGroup(spec, {
  key: 'call_events',
  name: 'Call Events',
  description: 'Watch calls to discover when they reach a final outcome.',
  eventSchema: output
})
  .routingMatchers(async ctx => [{ credentialScope: scope(ctx.auth.token, ctx.auth.baseUrl) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const now = Date.now();
      const credentialScope = scope(ctx.auth.token, ctx.auth.baseUrl);
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              state,
              ctx.input.state,
              'The saved Synthflow polling state is invalid.'
            );
      if (!saved || saved.credentialScope !== credentialScope) {
        return {
          events: [],
          updatedState: { credentialScope, activatedAt: now, lastScanAt: now, seen: [] }
        };
      }
      const from = Math.max(saved.activatedAt, now - lookback);
      if (saved.lastScanAt < from) ctx.warn('synthflow_polling_outage_exceeds_lookback');
      const seen = new Map(
        saved.seen
          .filter(entry => entry.startedAt >= from)
          .map(({ callId, startedAt }) => [callId, startedAt])
      );
      const client = new Client(ctx.auth);
      const agents = new Set<string>();
      const events: { payload: z.infer<typeof output>; idempotencyKey: string }[] = [];
      let requests = 0;
      for (let offset: number | null = 0; offset !== null; ) {
        requests++;
        const { response } = parseWithServiceError(
          agentsPage,
          await client.listAgents({ limit: 20, offset }),
          'Synthflow returned an invalid agent list.'
        );
        const items = Array.isArray(response.assistants)
          ? response.assistants
          : response.assistants
            ? [response.assistants]
            : [];
        for (const item of items) agents.add(item.model_id);
        offset = nextOffset(response.pagination, offset, items.length);
      }
      // Accounts with many agents or calls are covered over several polls.
      const ordered = [...agents];
      const first = Math.max(0, ordered.indexOf(saved.nextAgentId ?? ''));
      const queue = [...ordered.slice(first), ...ordered.slice(0, first)];
      let nextAgentId: string | undefined;
      for (const [index, model_id] of queue.entries()) {
        if (nextAgentId) break;
        for (let offset: number | null = 0; offset !== null; ) {
          if (requests >= requestBudget) {
            // An agent too large for one poll is passed over so the others still run.
            nextAgentId = index ? model_id : (queue[1] ?? model_id);
            ctx.warn('synthflow_polling_request_budget_reached');
            break;
          }
          requests++;
          const { response } = parseWithServiceError(
            callsPage,
            await client.listCalls({
              model_id,
              limit: 100,
              offset,
              from_date: from,
              to_date: now
            }),
            'Synthflow returned an invalid call list.'
          );
          for (const call of response.calls ?? []) {
            if (call.model_id != null && call.model_id !== model_id) {
              throw error('Synthflow returned a call for a different agent.');
            }
            const terminal = endStatuses.safeParse(call.call_status);
            if (!terminal.success || call.start_time == null || seen.has(call.call_id))
              continue;
            const startedAt = Number(call.start_time);
            if (startedAt < from || startedAt > now) continue;
            seen.set(call.call_id, startedAt);
            events.push({
              idempotencyKey: call.call_id,
              payload: {
                callId: call.call_id,
                agentId: model_id,
                status: terminal.data,
                startedAt: new Date(startedAt).toISOString(),
                durationSeconds: call.duration ?? undefined,
                endReason: call.end_call_reason ?? undefined,
                failureDetail: call.error_message ?? undefined,
                direction: call.type_of_call ?? undefined
              }
            });
          }
          offset = nextOffset(response.pagination, offset, response.calls?.length ?? 0);
        }
      }
      return {
        events,
        updatedState: {
          credentialScope,
          activatedAt: saved.activatedAt,
          lastScanAt: now,
          seen: [...seen].map(([callId, startedAt]) => ({ callId, startedAt })),
          ...(nextAgentId ? { nextAgentId } : {})
        }
      };
    }
  })
  .build();

export const callEnded = SlateTrigger.create(spec, {
  key: 'call_ended',
  name: 'Call Ended',
  description:
    'A Synthflow call reached a final outcome such as completion, failure, or no answer.'
})
  .triggerGroup(callEvents)
  .input(output)
  .output(output)
  .eventAttributes(['callId', 'agentId', 'status', 'direction'])
  .matches(value => output.safeParse(value).success)
  .map(async ctx => ({ type: 'call.ended', id: ctx.input.callId, output: ctx.input }))
  .build();
