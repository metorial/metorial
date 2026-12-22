import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { CountdownClient } from '../lib/client';
import { spec } from '../spec';

const hour = 3_600_000;
const window = 24 * hour;
const maxCollections = 50;
const count = z.number().nullish();
const outputSchema = z.object({
  collectionId: z.string(),
  collectionName: z.string().nullable(),
  resultSetId: z.number(),
  startedAt: z.string().nullable(),
  endedAt: z.string(),
  requestsCompleted: z.number().nullable(),
  requestsFailed: z.number().nullable(),
  resultsPageCount: z.number().nullable()
});
const collectionsSchema = z.object({
  total_count: z.number().nullish(),
  collections: z.array(z.object({ id: z.string(), name: z.string().nullish() }))
});
const resultsSchema = z.object({
  results: z
    .array(
      z.object({
        id: z.number(),
        started_at: z.string().nullish(),
        ended_at: z.string().nullish(),
        requests_completed: count,
        requests_failed: count,
        results_page_count: count
      })
    )
    .nullish()
});
const stateSchema = z.object({
  startedAt: z.number(),
  through: z.number(),
  seen: z.array(z.tuple([z.string(), z.number()]))
});

export const resultSetEvents = triggerGroup(spec, {
  key: 'result_set_events',
  name: 'Result Set Events',
  eventSchema: outputSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const now = Date.now();
      if (ctx.input.state == null)
        return { events: [], updatedState: { startedAt: now, through: now, seen: [] } };
      const state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'The saved Countdown API result set checkpoint is invalid.'
      );
      const from = state.through - window;
      const client = new CountdownClient(ctx.auth);
      const listed = parseWithServiceError(
        collectionsSchema,
        await client.listCollections({
          onlyWithResults: true,
          lastRunAfter: new Date(from).toISOString(),
          sortBy: 'last_run',
          sortDirection: 'descending',
          pageSize: maxCollections
        }),
        'Countdown API returned an invalid collection list.'
      );
      if ((listed.total_count ?? 0) > maxCollections)
        ctx.warn({
          message: 'Only the most recently run Countdown API collections were checked.',
          reason: 'countdown_collection_limit'
        });
      const seen = new Map(state.seen);
      const events: { payload: z.infer<typeof outputSchema>; idempotencyKey: string }[] = [];
      for (const collection of listed.collections) {
        const { results } = parseWithServiceError(
          resultsSchema,
          await client.listResultSets(collection.id),
          'Countdown API returned an invalid result set list.'
        );
        for (const result of results ?? []) {
          if (!result.ended_at) continue;
          const ended = Date.parse(result.ended_at);
          if (Number.isNaN(ended)) {
            ctx.warn('countdown_result_set_skipped');
            continue;
          }
          const key = `${collection.id}:${result.id}`;
          if (ended <= state.startedAt || ended < from || seen.has(key)) continue;
          seen.set(key, ended);
          events.push({
            idempotencyKey: key,
            payload: {
              collectionId: collection.id,
              collectionName: collection.name ?? null,
              resultSetId: result.id,
              startedAt: result.started_at ?? null,
              endedAt: result.ended_at,
              requestsCompleted: result.requests_completed ?? null,
              requestsFailed: result.requests_failed ?? null,
              resultsPageCount: result.results_page_count ?? null
            }
          });
        }
      }
      return {
        events,
        updatedState: {
          startedAt: state.startedAt,
          through: now,
          seen: [...seen].filter(([, ended]) => ended >= now - window)
        }
      };
    }
  })
  .build();

export const resultSetCompleted = SlateTrigger.create(spec, {
  key: 'result_set_completed',
  name: 'Result Set Completed',
  description: 'Occurs when a collection run finishes and a new result set is available.'
})
  .triggerGroup(resultSetEvents)
  .input(outputSchema)
  .output(outputSchema)
  .eventAttributes(['collectionId', 'resultSetId'])
  .matches(payload => outputSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'result_set.completed',
    id: `${input.collectionId}:${input.resultSetId}`,
    output: input
  }))
  .build();
