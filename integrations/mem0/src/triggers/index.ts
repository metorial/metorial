import {
  assertNewPageToken,
  createApiServiceError,
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client, eventsPageUrl } from '../lib/client';
import { spec } from '../spec';

const id = z.string().min(1).max(256);
const failed = z.literal('FAILED');
const timestamp = z.iso.datetime({ offset: true });
const epochMillis = z.int().nonnegative();
const pageLink = z.string().min(1).max(4096);
const page = z.object({
  results: z.array(z.object({ status: z.string() }).passthrough()).max(1000),
  next: pageLink.nullish()
});
const row = z.object({
  id: z.uuid(),
  event_type: id,
  status: failed,
  updated_at: timestamp,
  completed_at: timestamp.nullish(),
  // Mem0 documents no length limit, and a rejected row would stall the watch.
  error: z.string().nullish(),
  latency: z.number().nonnegative().nullish()
});
const identity = z.object({ orgId: id, projectId: id });
const seenLimit = 2000;
const cycleCheckpoint = z
  .object({ anchor: pageLink, span: z.int().positive(), steps: z.int().nonnegative() })
  .refine(({ steps, span }) => steps < span);
const checkpoint = identity
  .extend({
    activatedAt: epochMillis,
    through: epochMillis,
    seen: z.array(z.tuple([id, epochMillis])).max(seenLimit),
    scan: z.object({ until: epochMillis, next: pageLink, cycle: cycleCheckpoint }).optional()
  })
  .refine(
    value =>
      value.through >= value.activatedAt && (!value.scan || value.scan.until > value.through)
  );
const output = identity.extend({
  eventId: z.uuid(),
  eventType: id,
  status: failed,
  occurredAt: timestamp,
  error: z.string().nullable(),
  latencyMs: z.number().nullable()
});
const eventKey = (event: z.infer<typeof output>) => `${event.eventId}:${event.status}`;
const overlap = 60 * 60 * 1000;
const pageBudget = 10;

const repeatedPage = () => createApiServiceError('Mem0 repeated an events page link.');

// Brent's cycle detection uses one anchor across polls, so a link loop can
// span batches without making checkpoint size grow with project history.
const advanceCycle = (previous: z.infer<typeof cycleCheckpoint> | undefined, next: string) => {
  if (!previous) return { anchor: next, span: 1, steps: 0 };
  if (next === previous.anchor) throw repeatedPage();
  const steps = previous.steps + 1;
  return steps === previous.span
    ? { anchor: next, span: Math.min(previous.span * 2, Number.MAX_SAFE_INTEGER), steps: 0 }
    : { ...previous, steps };
};

const projectFor = async (client: Client, auth: { orgId?: string; projectId?: string }) =>
  parseWithServiceError(
    identity,
    auth.orgId && auth.projectId ? auth : await client.getCurrentUser(),
    'Connect with a Mem0 API key that identifies an organization and project.'
  );

export const memoryOperations = triggerGroup(spec, {
  key: 'memory_operations',
  name: 'Mem0 Failed Operations',
  description: 'Watch failed asynchronous operations in the connected Mem0 project.',
  eventSchema: output
})
  .routingMatchers(async ({ auth, config }) => [
    await projectFor(new Client({ ...auth, legacyScope: config }), auth)
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { auth, config, input } = ctx;
      const client = new Client({ ...auth, legacyScope: config });
      const scope = await projectFor(client, auth);
      const now = Date.now();
      if (input.state == null)
        return {
          events: [],
          updatedState: { ...scope, activatedAt: now, through: now, seen: [] }
        };

      const saved = parseWithServiceError(
        checkpoint,
        input.state,
        'The saved Mem0 checkpoint is invalid.'
      );
      if (saved.orgId !== scope.orgId || saved.projectId !== scope.projectId)
        throw createApiServiceError(
          'The connected Mem0 project has changed. Create a new watch.'
        );
      if (!saved.scan && now <= saved.through) return { events: [] };
      const lower = Math.max(saved.activatedAt, saved.through - overlap);
      const until = saved.scan?.until ?? now;
      const seen = new Map(saved.seen.filter(([, when]) => when >= lower));
      const events: { payload: z.infer<typeof output>; idempotencyKey: string }[] = [];
      const stateFor = (scan?: NonNullable<(typeof saved)['scan']>) =>
        parseWithServiceError(
          checkpoint,
          {
            ...scope,
            activatedAt: saved.activatedAt,
            through: scan ? saved.through : until,
            seen: pruneSeenEntries(
              Array.from(seen, ([key, at]) => ({ key, at })),
              {
                cutoff: scan ? lower : until - overlap,
                maxEntries: seenLimit,
                onOverflow: () => ctx.warn('mem0_event_dedup_limit')
              }
            ).map(({ key, at }) => [key, at]),
            ...(scan && { scan })
          },
          'The Mem0 watch exceeded its checkpoint limits.'
        );
      let scan = saved.scan;
      const tokens = new Set([eventsPageUrl(scan?.next ?? '').href]);
      for (let i = 0; i < pageBudget; i++) {
        const data = parseWithServiceError(
          page,
          await client.listEvents(scan?.next),
          'Mem0 returned an invalid events page.'
        );
        for (const raw of data.results) {
          if (!failed.safeParse(raw.status).success) continue;
          const item = parseWithServiceError(
            row,
            raw,
            'Mem0 returned an invalid failed event.'
          );
          const occurredAt = item.completed_at ?? item.updated_at;
          const when = Date.parse(occurredAt);
          if (when <= saved.activatedAt || when < lower || when > until) continue;
          const payload = {
            ...scope,
            eventId: item.id,
            eventType: item.event_type,
            status: item.status,
            occurredAt,
            error: item.error ?? null,
            latencyMs: item.latency ?? null
          };
          const key = eventKey(payload);
          if (seen.has(key)) continue;
          seen.set(key, when);
          events.push({ payload, idempotencyKey: key });
        }
        if (!data.next) return { events, updatedState: stateFor() };
        const next = eventsPageUrl(data.next).href;
        assertNewPageToken(tokens, next, repeatedPage);
        scan = { until, next, cycle: advanceCycle(scan?.cycle, next) };
      }
      // The runtime commits this page boundary and its events in the same
      // transaction. The watermark stays fixed until all pages are consumed.
      return { events, updatedState: stateFor(scan) };
    }
  })
  .build();

export const operationFailed = SlateTrigger.create(spec, {
  key: 'operation_failed',
  name: 'Operation Failed'
})
  .triggerGroup(memoryOperations)
  .input(output)
  .output(output)
  .eventAttributes(['projectId', 'eventId', 'eventType', 'status'])
  .matches(payload => output.safeParse(payload).success)
  .map(async ({ input }) => ({ id: eventKey(input), type: 'operation.failed', output: input }))
  .build();
