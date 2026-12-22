import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const overlap = 5 * 60_000;
const rowSchema = z.object({
  id: z.string().min(1),
  status: z.string(),
  createdAt: z.string().nullish(),
  updatedAt: z.string(),
  error: z.string().nullish(),
  input: z.record(z.string(), z.unknown()).nullish(),
  output: z.record(z.string(), z.unknown()).nullish()
});
const pageSchema = z.object({
  data: z.array(z.unknown()),
  metadata: z.object({ totalPages: z.number() })
});
const stateSchema = z.object({
  through: z.number(),
  seen: z.array(z.tuple([z.string(), z.number()]))
});
const researchSchema = z.object({
  researchId: z.string(),
  status: z.enum(['completed', 'failed']),
  query: z.string().nullable(),
  createdAt: z.string().nullable(),
  finishedAt: z.string(),
  error: z.string().nullable(),
  result: z.record(z.string(), z.unknown()).nullable()
});

export const researchEvents = triggerGroup(spec, {
  key: 'research_events',
  name: 'Research Events',
  eventSchema: researchSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved Linkup research checkpoint is invalid.'
            );
      const client = new Client(ctx.auth);
      const floor = state ? state.through - overlap : Date.now() - overlap;
      let through = state?.through ?? Date.now();
      const seen = new Map(state?.seen);
      const events: { payload: z.infer<typeof researchSchema>; idempotencyKey: string }[] = [];

      for (let page = 1; page <= 20; page++) {
        const response = parseWithServiceError(
          pageSchema,
          await client.listResearch({
            page,
            pageSize: 100,
            sortBy: 'updatedAt',
            sortDirection: 'desc'
          }),
          'Linkup returned an invalid research list.'
        );
        let reachedFloor = false;
        for (const value of response.data) {
          const parsed = rowSchema.safeParse(value);
          const at = parsed.success ? Date.parse(parsed.data.updatedAt) : Number.NaN;
          if (!parsed.success || Number.isNaN(at)) {
            ctx.warn('linkup_research_skipped');
            continue;
          }
          if (at < floor) {
            reachedFloor = true;
            break;
          }
          through = Math.max(through, at);
          const row = parsed.data;
          if (row.status !== 'completed' && row.status !== 'failed') continue;
          if (seen.has(row.id)) continue;
          seen.set(row.id, at);
          if (!state) continue;
          events.push({
            idempotencyKey: `${row.id}:${row.status}`,
            payload: {
              researchId: row.id,
              status: row.status,
              query: typeof row.input?.q === 'string' ? row.input.q : null,
              createdAt: row.createdAt ?? null,
              finishedAt: row.updatedAt,
              error: row.error ?? null,
              result: row.output ?? null
            }
          });
        }
        if (reachedFloor || page >= response.metadata.totalPages) break;
        if (page === 20) ctx.warn('linkup_research_truncated');
      }

      return {
        events,
        updatedState: {
          through,
          seen: [...seen].filter(([, at]) => at >= through - overlap)
        }
      };
    }
  })
  .build();

export const researchFinished = SlateTrigger.create(spec, {
  key: 'research_finished',
  name: 'Research Finished'
})
  .triggerGroup(researchEvents)
  .input(researchSchema)
  .output(researchSchema)
  .eventAttributes(['researchId', 'status'])
  .matches(payload => researchSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: `research.${input.status}`,
    id: `${input.researchId}:${input.status}`,
    output: input
  }))
  .build();
