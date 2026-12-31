import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { MetorialClient } from '../lib/client';
import { spec } from '../spec';

const overlap = 10 * 60_000;
// Larger organizations are covered over several polls, continuing at the next instance.
const requestBudget = 500;
const rowSchema = z.object({
  id: z.string(),
  code: z.string().nullish(),
  message: z.string().nullish(),
  session_id: z.string().nullish(),
  provider_run_id: z.string().nullish(),
  connection_id: z.string().nullish(),
  group_id: z.string().nullish(),
  created_at: z.string()
});
const pageSchema = z.object({
  items: z.array(rowSchema),
  pagination: z.object({ has_more_after: z.boolean(), after: z.string().nullish() })
});
const instancesSchema = z.object({
  items: z.array(z.object({ id: z.string() })),
  pagination: z.object({ has_more_after: z.boolean() }).optional()
});
const outputSchema = z.object({
  errorId: z.string(),
  instanceId: z.string(),
  code: z.string().nullable(),
  message: z.string().nullable(),
  sessionId: z.string().nullable(),
  providerRunId: z.string().nullable(),
  connectionId: z.string().nullable(),
  errorGroupId: z.string().nullable(),
  createdAt: z.string()
});
const stateSchema = z.object({
  through: z.number(),
  seen: z.array(z.tuple([z.string(), z.number()])),
  sweep: z.object({ startedAt: z.number(), next: z.string() }).optional()
});

type ConnectionAuth = { token: string; customApiUrl?: string };

const get = async ({
  auth,
  ...input
}: {
  auth: ConnectionAuth;
  path: string;
  instanceId?: string;
  query: Record<string, unknown>;
}) => {
  const response = await new MetorialClient(auth).callEndpoint({
    method: 'get',
    token: auth.token,
    ...input
  });
  return response.kind === 'json' ? response.data : undefined;
};

const listInstanceIds = async (auth: ConnectionAuth, onTruncated: () => void) => {
  const ids: string[] = [];
  let after: string | undefined;
  for (let page = 0; page < 10; page++) {
    const response = parseWithServiceError(
      instancesSchema,
      await get({ path: '/instances', auth, query: { limit: 100, after } }),
      'Metorial returned an invalid instance list.'
    );
    ids.push(...response.items.map(item => item.id));
    after = response.items.at(-1)?.id;
    if (!response.pagination?.has_more_after || !after) return ids;
  }
  onTruncated();
  return ids;
};

export const sessionErrorEvents = triggerGroup(spec, {
  key: 'session_error_events',
  name: 'Session Error Events',
  eventSchema: outputSchema
})
  .routingMatchers(async ctx => [
    { connection: seenEntryKey(ctx.auth.organizationId ?? ctx.auth.token) }
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const now = Date.now();
      if (ctx.input.state == null)
        return { events: [], updatedState: { through: now, seen: [] } };
      const state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'The saved Metorial session error checkpoint is invalid.'
      );
      const from = state.through - overlap;
      const startedAt = state.sweep?.startedAt ?? now;
      const previous = new Map(state.seen);
      const events: { payload: z.infer<typeof outputSchema>; idempotencyKey: string }[] = [];
      const instanceIds = await listInstanceIds(ctx.auth, () =>
        ctx.warn('metorial_instance_list_truncated')
      );
      const first = state.sweep ? Math.max(0, instanceIds.indexOf(state.sweep.next)) : 0;
      let requests = 0;
      let next: string | undefined;
      for (const instanceId of instanceIds.slice(first)) {
        if (requests >= requestBudget) {
          next = instanceId;
          ctx.warn('metorial_session_errors_continue_next_poll');
          break;
        }
        let after: string | undefined;
        let complete = false;
        for (let page = 0; page < 20 && !complete; page++) {
          requests++;
          const response = parseWithServiceError(
            pageSchema,
            await get({
              path: '/session-errors',
              auth: ctx.auth,
              instanceId,
              query: { limit: 100, order: 'desc', after }
            }),
            'Metorial returned an invalid session error list.'
          );
          for (const row of response.items) {
            const at = Date.parse(row.created_at);
            if (at < from) {
              complete = true;
              continue;
            }
            if (previous.has(row.id)) continue;
            previous.set(row.id, at);
            events.push({
              idempotencyKey: row.id,
              payload: {
                errorId: row.id,
                instanceId,
                code: row.code ?? null,
                message: row.message ?? null,
                sessionId: row.session_id ?? null,
                providerRunId: row.provider_run_id ?? null,
                connectionId: row.connection_id ?? null,
                errorGroupId: row.group_id ?? null,
                createdAt: row.created_at
              }
            });
          }
          // Lists that page by cursor return it; otherwise the last id continues the list.
          // https://metorial.com/api/session-errors
          after = response.pagination.after ?? response.items.at(-1)?.id;
          complete ||= !response.pagination.has_more_after || !after;
        }
        // Failing here would widen the window on every retry; keep the newest errors.
        if (!complete) ctx.warn('metorial_session_errors_truncated');
      }
      return {
        events: events.reverse(),
        updatedState: {
          // The window only advances once every instance has been read.
          through: next ? state.through : startedAt,
          seen: [...previous].filter(([, at]) => at >= startedAt - overlap),
          ...(next ? { sweep: { startedAt, next } } : {})
        }
      };
    }
  })
  .build();

export const sessionErrorRecorded = SlateTrigger.create(spec, {
  key: 'session_error_recorded',
  name: 'Session Error Recorded'
})
  .triggerGroup(sessionErrorEvents)
  .input(outputSchema)
  .output(outputSchema)
  .eventAttributes(['code', 'instanceId'])
  .matches(payload => outputSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'session_error.created',
    id: input.errorId,
    output: input
  }))
  .build();
