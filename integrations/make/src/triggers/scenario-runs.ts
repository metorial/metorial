import {
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { clientFor } from '../lib/client';
import { id, invalid, parse, z, zone } from '../lib/schemas';
import { spec } from '../spec';

const selectionSchema = z.object({
  scenarioId: id.describe('Scenario ID returned by List Scenarios.')
});
const time = z.number().int().nonnegative();
const stateSchema = selectionSchema
  .extend({
    userId: id,
    zone,
    start: time,
    through: time,
    seen: z.array(seenEntrySchema).max(4000)
  })
  .refine(value => value.through >= value.start);
const statuses = ['success', 'warning', 'error'] as const;
const names = {
  success: ['scenario_run_succeeded', 'Scenario Run Succeeded'],
  warning: ['scenario_run_warned', 'Scenario Run Finished With Warnings'],
  error: ['scenario_run_failed', 'Scenario Run Failed']
} as const;
const eventSchema = z.object({
  scenarioId: id,
  executionId: z.string().min(1).max(512),
  status: z.enum(statuses),
  loggedAt: z.iso.datetime({ offset: true }),
  durationMs: z.number().int().nonnegative().optional(),
  operations: z.number().int().nonnegative().optional()
});
type Event = z.infer<typeof eventSchema>;
const overlap = 60 * 60_000;
const lag = 2 * 60_000;
const eventId = (event: Event) => JSON.stringify([event.scenarioId, event.executionId]);
const owner = async (client: ReturnType<typeof clientFor>) => ({
  zone: client.zoneUrl,
  userId: (await client.getCurrentUser()).id
});

export const scenarioRuns = triggerGroup(spec, {
  key: 'scenario_runs',
  name: 'Scenario Run Events',
  selectionSchema,
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      const { scenarioId } = parse(selectionSchema, ctx.input.selection);
      const client = clientFor(ctx);
      const identity = await owner(client);
      const now = Date.now();
      if (ctx.input.state === null) {
        await client.getScenario(scenarioId);
        return {
          events: [],
          updatedState: { ...identity, scenarioId, start: now, through: now, seen: [] }
        };
      }
      const state = parse(stateSchema, ctx.input.state);
      if (
        state.userId !== identity.userId ||
        state.zone !== identity.zone ||
        state.scenarioId !== scenarioId
      )
        throw invalid(
          'The Make run checkpoint belongs to a different connection or scenario.'
        );
      const from = Math.max(state.start, state.through - overlap);
      const through = now - lag;
      if (through <= state.through) return { events: [] };
      const seen = new Set(state.seen.map(entry => entry.key));
      const entries = [...state.seen];
      const events: { payload: Event; idempotencyKey: string }[] = [];
      const logIds = new Set<string>();
      let offset = 0;
      let latest = state.through;
      const limit = 100;
      const commit = (upTo: number) => ({
        events,
        updatedState: {
          ...state,
          through: upTo,
          seen: pruneSeenEntries(entries, {
            cutoff: upTo - overlap,
            maxEntries: 4000,
            onOverflow: () => {
              throw invalid('The Make run deduplication window exceeded its state limit.');
            }
          })
        }
      });
      for (let page = 0; page < 20; page++) {
        const { scenarioLogs } = await client.getScenarioLogs(scenarioId, {
          from,
          to: through,
          ascending: true,
          limit,
          offset
        });
        if (scenarioLogs.length === 0) return commit(through);
        for (const log of scenarioLogs) {
          if (!log.imtId || logIds.has(log.imtId))
            throw invalid(
              'Make returned an incomplete or repeated log page; the checkpoint was not advanced.'
            );
          logIds.add(log.imtId);
          const logged = Date.parse(String(log.timestamp));
          if (logged > latest && logged <= through) latest = logged;
          const status =
            log.status === 1
              ? 'success'
              : log.status === 2
                ? 'warning'
                : log.status === 3
                  ? 'error'
                  : null;
          if (!status || log.type === 'modify') continue;
          // A parked or running execution is not terminal, even if it carries old numeric status.
          if (log.displayStatus !== undefined && log.displayStatus !== status.toUpperCase())
            continue;
          const payload = parse(eventSchema, {
            scenarioId,
            executionId: log.id,
            status,
            loggedAt: log.timestamp,
            durationMs: log.duration,
            operations: log.operations
          });
          const at = Date.parse(payload.loggedAt);
          if (at <= state.start || at < from || at > through) continue;
          const idempotencyKey = eventId(payload);
          const key = seenEntryKey(idempotencyKey);
          if (seen.has(key)) continue;
          seen.add(key);
          entries.push({ key, at });
          events.push({ payload, idempotencyKey });
        }
        offset += scenarioLogs.length;
      }
      // A backlog larger than one poll resumes from the last run read.
      if (latest > state.through) return commit(latest);
      throw invalid(
        'Make returned more run log pages than can be read in one poll; the checkpoint was not advanced.'
      );
    }
  })
  .routingMatchers(async ctx => [await owner(clientFor(ctx))])
  .build();

export const scenarioRunTriggers = statuses.map(status =>
  SlateTrigger.create(spec, { key: names[status][0], name: names[status][1] })
    .triggerGroup(scenarioRuns)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['scenarioId', 'executionId', 'status'])
    .matches(payload => eventSchema.safeParse(payload).data?.status === status)
    .map(async ({ input }) => ({
      type: `scenario.run.${status}`,
      id: eventId(input),
      output: input
    }))
    .build()
);
