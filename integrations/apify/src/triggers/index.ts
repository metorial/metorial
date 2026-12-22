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
import { ApifyClient } from '../lib/client';
import { spec } from '../spec';

const pageSize = 1000;
const runLimit = 50_000;
const seenLimit = 20_000;
const day = 86_400_000;
const overlap = 3_600_000;
const id = z.string().min(1).max(128);
const identity = z.object({ id });
const datetime = z.iso.datetime({ offset: true });
const terminal = z.enum(['SUCCEEDED', 'FAILED', 'ABORTED', 'TIMED-OUT']);
const runPage = z.object({
  total: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
  count: z.number().int().nonnegative(),
  desc: z.literal(false),
  items: z
    .array(
      z.object({
        id,
        actId: id,
        actorTaskId: id.nullish(),
        status: z.string().min(1),
        startedAt: datetime,
        finishedAt: datetime.nullish()
      })
    )
    .max(pageSize)
});
const checkpoint = z.object({
  accountId: id,
  activatedAt: z.number().int().nonnegative(),
  through: z.number().int().nonnegative(),
  seen: z.array(seenEntrySchema).max(seenLimit)
});
const finished = z.object({
  runId: id,
  actorId: id,
  actorTaskId: id.nullable(),
  startedAt: datetime,
  finishedAt: datetime,
  status: terminal
});

const connection = async (client: ApifyClient) => {
  const account = parseWithServiceError(
    identity,
    await client.getRunEventPrincipal(),
    'Apify returned an invalid account identity.'
  );
  return { accountId: account.id };
};
const pollError = (message: string) =>
  createApiServiceError(message, { reason: 'apify_run_events' });
const eventId = (event: z.infer<typeof finished>) =>
  `${event.runId}:${new Date(event.finishedAt).toISOString()}`;

export const actorRunEvents = triggerGroup(spec, {
  key: 'actor_runs',
  name: 'Actor Run Events',
  description: 'Watch recently started Actor runs for terminal status.',
  eventSchema: finished
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const now = Date.now();
      const client = new ApifyClient(ctx.auth);
      const scope = await connection(client);
      const state =
        ctx.input.state === null
          ? { ...scope, activatedAt: now, through: now, seen: [] }
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'Invalid Apify run checkpoint.'
            );
      if (state.accountId !== scope.accountId || state.activatedAt > state.through)
        throw pollError('The run checkpoint does not match this Apify account.');
      if (state.through > now) return { events: [] };

      const startedAfter = new Date(now - day).toISOString();
      const startedBefore = new Date(now).toISOString();
      const earliestFinish = state.through - overlap;
      const seen = new Map(state.seen.map(entry => [entry.key, entry]));
      const runIds = new Set<string>();
      const events: { payload: z.infer<typeof finished>; idempotencyKey: string }[] = [];
      let total: number | undefined;
      let offset = 0;
      while (true) {
        const page = parseWithServiceError(
          runPage,
          await client.listRunEventPage({
            startedAfter,
            startedBefore,
            offset,
            limit: pageSize
          }),
          'Apify returned an invalid actor run page.'
        );
        total ??= page.total;
        if (
          page.total !== total ||
          page.offset !== offset ||
          page.count !== page.items.length ||
          offset + page.count > total ||
          (page.count === 0 && offset < total)
        )
          throw pollError('Apify actor run pagination changed during polling.');

        for (const run of page.items) {
          if (runIds.has(run.id))
            throw pollError('Apify repeated an actor run during polling.');
          runIds.add(run.id);
          const status = terminal.safeParse(run.status);
          if (!status.success) continue;
          if (!run.finishedAt)
            throw pollError('Apify omitted the finish time of a terminal run.');
          const at = Date.parse(run.finishedAt);
          if (at <= state.activatedAt || at < earliestFinish || at > now) continue;
          const payload = {
            runId: run.id,
            actorId: run.actId,
            actorTaskId: run.actorTaskId ?? null,
            startedAt: run.startedAt,
            finishedAt: run.finishedAt,
            status: status.data
          };
          const idempotencyKey = eventId(payload);
          const key = seenEntryKey(idempotencyKey);
          if (seen.has(key)) continue;
          seen.set(key, { key, at });
          events.push({ payload, idempotencyKey });
        }

        offset += page.count;
        // Runs are sorted oldest first, so an oversized window skips to its newest end.
        if (offset < total - runLimit) {
          ctx.warn({
            message:
              'Apify started over 50,000 runs in 24 hours; only the newest are checked.',
            total
          });
          offset = total - runLimit;
        }
        if (offset >= total) {
          return {
            events,
            updatedState: {
              ...scope,
              activatedAt: state.activatedAt,
              through: now,
              seen: pruneSeenEntries(seen.values(), {
                cutoff: now - overlap,
                maxEntries: seenLimit,
                onOverflow: dropped =>
                  ctx.warn({ message: 'Apify run history was trimmed.', dropped })
              })
            }
          };
        }
      }
    }
  })
  .routingMatchers(async ctx => [await connection(new ApifyClient(ctx.auth))])
  .build();

export const actorRunFinished = SlateTrigger.create(spec, {
  key: 'actor_run_finished',
  name: 'Actor Run Finished',
  description: 'An Apify Actor run finished successfully, failed, was aborted, or timed out.'
})
  .triggerGroup(actorRunEvents)
  .input(finished)
  .output(finished)
  .eventAttributes(['actorId', 'actorTaskId', 'runId', 'status'])
  .matches(payload => finished.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'actor_run.finished',
    id: eventId(input),
    output: input
  }))
  .build();
