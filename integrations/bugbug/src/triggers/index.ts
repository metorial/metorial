import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const uuid = z.uuid();
const date = z.iso.datetime({ offset: true });
const kind = z.enum(['test', 'suite', 'schedule']);
const entity = z.object({ id: uuid, name: z.string().optional() });
const finishStatus = z.enum(['passed', 'failed', 'error']);
const status = z.enum(['running', ...finishStatus.options]);
const families = {
  testStarted: ['test_started', 'Test Started', 'test.started', 'test'],
  testFinished: ['test_finished', 'Test Finished', 'test.finished', 'test'],
  suiteStarted: ['suite_started', 'Suite Started', 'suite.started', 'suite'],
  suiteFinished: ['suite_finished', 'Suite Finished', 'suite.finished', 'suite'],
  scheduleStarted: ['schedule_started', 'Schedule Started', 'schedule.started', 'schedule'],
  scheduleFinished: ['schedule_finished', 'Schedule Finished', 'schedule.finished', 'schedule']
} as const;
const eventName = z.enum(Object.keys(families) as (keyof typeof families)[]);
const eventSchema = z
  .object({
    id: z.string().min(1),
    eventType: eventName,
    timestampMs: z.number().int().positive(),
    project: entity,
    execution: z.object({
      id: uuid,
      status,
      started: date.optional(),
      finished: date.optional()
    }),
    test: entity.optional(),
    suite: entity.optional(),
    schedule: entity.optional()
  })
  .refine(event => event[families[event.eventType][3]] !== undefined);
type Event = z.infer<typeof eventSchema>;

const run = z.object({
  id: uuid,
  status: z.string(),
  started: date.nullable(),
  ended: date.nullable()
});
const namedRun = run.extend({ name: z.string().nullish() });
const testRun = namedRun.extend({ testId: uuid.nullable() });
const suiteRun = namedRun.extend({ suiteId: uuid.nullable() });
const scheduleRun = run.extend({ created: date, scheduleId: uuid.nullable() });
const schedule = z.object({ id: uuid, name: z.string().nullish() });
// `checked` is when the run was last seen unfinished.
const tracked = { id: uuid, checked: z.number().int().positive().optional() };
const pendingRun = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('test'), ...tracked }),
  z.object({ kind: z.literal('suite'), ...tracked }),
  z.object({ kind: z.literal('schedule'), ...tracked, scheduleId: uuid, created: date })
]);
type PendingRun = z.infer<typeof pendingRun>;
const maxPending = 1000;
const checkpoint = z.object({
  projectId: uuid,
  through: z.number().int().positive(),
  pending: z.array(pendingRun).max(maxPending),
  // Set while schedule histories of one window are still being read.
  resume: z.object({ through: z.number().int().positive(), schedule: uuid }).optional()
});
const pageSize = 100;
// At most this many unfinished test and suite runs are re-read per poll.
const maxRechecks = 300;
// Past this, remaining schedules are read on the next poll.
const readBudget = 600;
const maxReads = 1500;
const initialLookback = 86_400_000;
const readDelay = 120_000;
const rateLimitPause = 1000;
const rateLimitRetries = 3;
const page = <T extends z.ZodType>(row: T) =>
  z.object({ results: z.array(row), next: z.string().nullish() });
const runKey = (family: z.infer<typeof kind>, runId: string) => `${family}:${runId}`;

// BugBug allows 5 requests per second per token and asks callers to pause after a 429.
// https://docs.bugbug.io/integrations/public-api
async function retryRateLimited<T>(request: () => Promise<T>) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await request();
    } catch (error) {
      if (attempt > rateLimitRetries || getUpstreamErrorStatus(error) !== 429) throw error;
      await new Promise(resolve => setTimeout(resolve, rateLimitPause));
    }
  }
}

async function getProject(client: Client) {
  const { results, next } = parseWithServiceError(
    page(entity.extend({ name: z.string().nullish() })),
    await retryRateLimited(() => client.listProjects({ page: 1, pageSize: 2 })),
    'BugBug returned an invalid project list.'
  );
  if (results.length !== 1 || next) {
    throw createApiServiceError('Connect a BugBug API token scoped to one project.');
  }
  const project = results[0]!;
  return { id: project.id.toLowerCase(), name: project.name ?? undefined };
}

export const runEvents = triggerGroup(spec, {
  key: 'run_events',
  name: 'Run Events',
  description: 'Detects starts and finishes in BugBug test, suite, and schedule run history.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const client = new Client(ctx.auth);
      const project = await getProject(client);
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'Invalid BugBug run checkpoint.'
            );
      if (saved && saved.projectId !== project.id) {
        throw createApiServiceError(
          'The BugBug run checkpoint belongs to a different project.'
        );
      }

      const resume = saved?.resume;
      const through = resume?.through ?? Date.now() - readDelay;
      if (saved && !resume && saved.through >= through) return { events: [] };
      const since = saved?.through ?? through;
      let reads = 0;
      const read = async <T>(request: () => Promise<T>) => {
        if (++reads > maxReads) {
          throw createApiServiceError('BugBug run discovery exceeded its read limit.');
        }
        return retryRateLimited(request);
      };
      const scan = async <T extends z.ZodType>(
        schema: T,
        request: (pageNumber: number) => Promise<unknown>,
        visit: (rows: z.output<T>[]) => boolean | void
      ) => {
        for (let pageNumber = 1; ; pageNumber++) {
          const batch = parseWithServiceError(
            page(schema),
            await read(() => request(pageNumber)),
            'BugBug returned an invalid run history page.'
          );
          if (visit(batch.results) === false || !batch.next) break;
        }
      };
      const events = new Map<string, { payload: Event; idempotencyKey: string }>();
      const checked = new Set<string>();
      const pending = new Map<string, PendingRun>();
      const previousPending = new Map(
        saved?.pending.map(entry => [runKey(entry.kind, entry.id), entry])
      );
      const observe = (
        source: PendingRun,
        row: z.infer<typeof run>,
        resourceId: string | null,
        name?: string | null
      ) => {
        const key = runKey(source.kind, row.id);
        if (checked.has(key)) return;
        checked.add(key);
        if (!resourceId) return;
        const after = previousPending.get(key)?.checked ?? since;
        const started = row.started ? Date.parse(row.started) : undefined;
        const ended = row.ended ? Date.parse(row.ended) : undefined;
        const final = finishStatus.safeParse(row.status);
        const emit = (
          time: number | undefined,
          phase: 'Started' | 'Finished',
          state: z.infer<typeof status>
        ) => {
          if (time === undefined || time <= after || time > through) return;
          const eventType = `${source.kind}${phase}` as keyof typeof families;
          const id = `${project.id}:${source.kind}:${row.id}:${phase.toLowerCase()}`;
          events.set(id, {
            idempotencyKey: id,
            payload: {
              id,
              eventType,
              project,
              timestampMs: time,
              [source.kind]: { id: resourceId, name: name ?? undefined },
              execution: {
                id: row.id,
                status: state,
                started: row.started ?? undefined,
                finished: phase === 'Finished' ? (row.ended ?? undefined) : undefined
              }
            }
          });
        };
        emit(started, 'Started', 'running');
        if (final.success) emit(ended, 'Finished', final.data);
        if (
          (ended !== undefined && ended > through) ||
          (ended === undefined &&
            !final.success &&
            row.status !== 'stopped' &&
            row.status !== 'skipped')
        ) {
          pending.set(key, { ...source, checked: through });
        }
      };

      // The first pass finds recent in-flight runs without replaying past starts or finishes.
      const lower = saved ? since : through - initialLookback;
      const history = {
        pageSize,
        startedAfter: new Date(lower - 1).toISOString(),
        startedBefore: new Date(through + 1).toISOString(),
        ordering: '-started'
      };
      // A resumed poll already read the test and suite histories of this window.
      if (!resume) {
        await scan(
          testRun,
          page => client.listTestRuns({ ...history, page }),
          rows => {
            for (const row of rows)
              observe({ kind: 'test', id: row.id }, row, row.testId, row.name);
          }
        );
        await scan(
          suiteRun,
          page => client.listSuiteRuns({ ...history, page }),
          rows => {
            for (const row of rows)
              observe({ kind: 'suite', id: row.id }, row, row.suiteId, row.name);
          }
        );
      }

      // A late finish is still discoverable after the start drops out of the list filter.
      const scheduleCutoffs = new Map<string, number>();
      let rechecks = 0;
      const missing = new Set<string>();
      for (const previous of saved?.pending ?? []) {
        if (previous.kind === 'schedule') {
          const before = scheduleCutoffs.get(previous.scheduleId) ?? lower;
          scheduleCutoffs.set(
            previous.scheduleId,
            Math.min(before, Date.parse(previous.created))
          );
          continue;
        }
        if (resume || checked.has(runKey(previous.kind, previous.id))) continue;
        if (rechecks >= maxRechecks) continue;
        rechecks++;
        try {
          const row = await read<unknown>(() =>
            previous.kind === 'test'
              ? client.getTestRun(previous.id)
              : client.getSuiteRun(previous.id)
          );
          if (previous.kind === 'test') {
            const test = parseWithServiceError(
              testRun,
              row,
              'BugBug returned an invalid test run.'
            );
            if (test.id !== previous.id)
              throw createApiServiceError('BugBug returned the wrong test run.');
            observe(previous, test, test.testId, test.name);
          } else {
            const suite = parseWithServiceError(
              suiteRun,
              row,
              'BugBug returned an invalid suite run.'
            );
            if (suite.id !== previous.id)
              throw createApiServiceError('BugBug returned the wrong suite run.');
            observe(previous, suite, suite.suiteId, suite.name);
          }
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
          missing.add(runKey(previous.kind, previous.id));
          ctx.warn('bugbug_pending_run_not_found');
        }
      }

      const schedules = new Map<string, z.infer<typeof schedule>>();
      await scan(
        schedule,
        page => client.listSchedules({ pageSize, page }),
        rows => {
          for (const row of rows) schedules.set(row.id, row);
        }
      );
      // Schedule history has no date filter or per-run lookup; page in creation order.
      const ordered = [...schedules.values()];
      const first = Math.max(
        0,
        ordered.findIndex(row => row.id === resume?.schedule)
      );
      const scanned = new Set<string>();
      let next: string | undefined;
      for (const watched of ordered.slice(first)) {
        if (scanned.size && reads >= readBudget) {
          next = watched.id;
          ctx.warn('bugbug_schedules_continue_next_poll');
          break;
        }
        scanned.add(watched.id);
        const cutoff = scheduleCutoffs.get(watched.id) ?? lower;
        await scan(
          scheduleRun,
          page => client.listScheduleRuns(watched.id, { pageSize, page }),
          rows => {
            for (const row of rows) {
              const created = Date.parse(row.created);
              if (created < cutoff) return false;
              if (created > through) continue;
              if (row.scheduleId !== null && row.scheduleId !== watched.id) {
                throw createApiServiceError('BugBug returned a run for a different schedule.');
              }
              observe(
                { kind: 'schedule', id: row.id, scheduleId: watched.id, created: row.created },
                row,
                watched.id,
                watched.name
              );
            }
          }
        );
      }

      // Runs not re-read this time stay first in line for the next poll.
      const deferred = (saved?.pending ?? [])
        .filter(entry => {
          const key = runKey(entry.kind, entry.id);
          if (checked.has(key) || missing.has(key)) return false;
          return (
            entry.kind !== 'schedule' ||
            (schedules.has(entry.scheduleId) && !scanned.has(entry.scheduleId))
          );
        })
        .map(entry => ({ ...entry, checked: entry.checked ?? since }));
      const unfinished = [...deferred, ...pending.values()];
      if (unfinished.length > maxPending) ctx.warn('bugbug_pending_run_limit');
      return {
        events: [...events.values()].sort(
          (a, b) => a.payload.timestampMs - b.payload.timestampMs
        ),
        updatedState: {
          projectId: project.id,
          through: next ? since : through,
          pending: unfinished.slice(0, maxPending),
          ...(next ? { resume: { through, schedule: next } } : {})
        }
      };
    }
  })
  .routingMatchers(async ctx => [{ projectId: (await getProject(new Client(ctx.auth))).id }])
  .build();

const output = z.object({
  projectId: uuid,
  resourceId: uuid,
  runId: uuid,
  status,
  timestampMs: z.number().int().positive(),
  details: eventSchema
});

export const runTriggers = Object.entries(families).map(
  ([eventType, [key, name, type, resource]]) =>
    SlateTrigger.create(spec, {
      key,
      name,
      description: `Detects a BugBug ${name.toLowerCase()} event.`
    })
      .triggerGroup(runEvents)
      .input(eventSchema)
      .output(output)
      .eventAttributes(['projectId', 'resourceId', 'runId', 'status'])
      .matches(payload => {
        const parsed = eventSchema.safeParse(payload);
        return parsed.success && parsed.data.eventType === eventType;
      })
      .map(async ({ input }) => {
        const resourceDetails = input[resource];
        if (!resourceDetails)
          throw createApiServiceError('The BugBug run is missing its resource.');
        return {
          id: input.id,
          type,
          output: {
            projectId: input.project.id,
            resourceId: resourceDetails.id,
            runId: input.execution.id,
            status: input.execution.status,
            timestampMs: input.timestampMs,
            details: input
          }
        };
      })
      .build()
);
