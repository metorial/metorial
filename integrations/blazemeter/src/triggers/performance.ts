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
import { BlazeMeterClient } from '../lib/client';
import { spec } from '../spec';
import { getMonitoringToken } from './connection';

const id = z.number().int().positive();
const seconds = z.number().int().nonnegative();
const selection = z.object({
  workspaceId: id.describe('Performance workspace ID. Use List Workspaces to find it.')
});
const report = z.object({
  id,
  name: z.string(),
  ended: seconds.nullish(),
  created: seconds.nullish(),
  projectId: id.nullish(),
  testId: id.nullish(),
  testCollectionId: id.nullish(),
  reportStatus: z.string().nullish(),
  passed: z.boolean().nullish()
});
const list = z.object({ skip: seconds, total: seconds, result: z.array(report) });
const event = report
  .omit({ id: true })
  .extend({ workspaceId: id, masterId: id, ended: seconds.positive() });
const stateSchema = selection.extend({ activatedAt: seconds, seen: z.array(seenEntrySchema) });
const scanLimit = 10;
const pageSize = 100;
const windowSeconds = 48 * 60 * 60;
const keyFor = (value: z.infer<typeof event>) => `${value.workspaceId}:${value.masterId}`;

export const performanceRuns = triggerGroup(spec, {
  key: 'performance_runs',
  name: 'Performance Test Runs',
  eventSchema: event,
  selectionSchema: selection
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { workspaceId } = parseWithServiceError(
        selection,
        ctx.input.selection,
        'Select a BlazeMeter performance workspace.'
      );
      const client = new BlazeMeterClient(ctx.auth);
      const now = Math.floor(Date.now() / 1000);
      if (ctx.input.state == null) {
        const workspace = parseWithServiceError(
          z.object({ id }),
          await client.getWorkspace(workspaceId),
          'BlazeMeter did not return the performance workspace.'
        );
        if (workspace.id !== workspaceId)
          throw createApiServiceError('BlazeMeter returned the wrong workspace.');
        return { events: [], updatedState: { workspaceId, activatedAt: now, seen: [] } };
      }
      const state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'Invalid BlazeMeter performance polling state.'
      );
      if (state.workspaceId !== workspaceId)
        throw createApiServiceError(
          'The BlazeMeter polling state belongs to another workspace.'
        );
      const cutoff = Math.max(state.activatedAt, now - windowSeconds);
      const seen = new Map(state.seen.map(entry => [entry.key, entry]));
      const events: { payload: z.infer<typeof event>; idempotencyKey: string }[] = [];
      let skip = 0;
      for (let page = 0; page < scanLimit; page++) {
        const result = parseWithServiceError(
          list,
          await client.listWorkspaceMasters({
            workspaceId,
            endTime: now,
            skip,
            limit: pageSize
          }),
          'BlazeMeter returned an invalid performance test run page.'
        );
        if (result.skip !== skip || (!result.result.length && skip < result.total))
          throw createApiServiceError(
            'BlazeMeter returned an inconsistent performance test run page.'
          );
        for (const { id: masterId, ended, ...fields } of result.result) {
          if (!ended || ended <= cutoff || ended > now) continue;
          const payload = { workspaceId, masterId, ended, ...fields };
          const idempotencyKey = keyFor(payload);
          const key = seenEntryKey(idempotencyKey);
          if (seen.has(key)) continue;
          seen.set(key, { key, at: ended });
          events.push({ payload, idempotencyKey });
        }
        skip += result.result.length;
        if (skip >= result.total) break;
        if (page === scanLimit - 1)
          ctx.warn({
            reason: 'blazemeter_performance_scan_limit',
            message: 'Only the first ten pages of BlazeMeter performance runs were checked.'
          });
      }
      return {
        events,
        updatedState: {
          ...state,
          seen: pruneSeenEntries(seen.values(), {
            cutoff,
            maxEntries: 4000,
            onOverflow: dropped =>
              ctx.warn({
                reason: 'blazemeter_performance_dedup_limit',
                message: `Forgot ${dropped} older test run IDs.`
              })
          })
        }
      };
    }
  })
  .routingMatchers(async ctx => {
    if (getMonitoringToken(ctx.auth)) return [];
    const user = parseWithServiceError(
      z.object({ id: z.union([id, z.string().min(1)]) }),
      await new BlazeMeterClient(ctx.auth).getCurrentUser(),
      'BlazeMeter did not return the authenticated user.'
    );
    return [{ userId: String(user.id) }];
  })
  .build();

export const performanceRunEnded = SlateTrigger.create(spec, {
  key: 'performance_run_ended',
  name: 'Performance Test Run Ended',
  description: 'Observe that a performance test run ended. The report may still be processing.'
})
  .authMethods(['api_key'])
  .triggerGroup(performanceRuns)
  .input(event)
  .output(event)
  .eventAttributes(['workspaceId', 'masterId', 'projectId', 'testId', 'reportStatus'])
  .matches(payload => event.safeParse(payload).success)
  .map(async ctx => ({
    type: 'performance_run.ended',
    id: keyFor(ctx.input),
    output: ctx.input
  }))
  .build();
