import {
  assertNewPageToken,
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const overlap = 30 * 60_000;
const outputSchema = z.object({
  processId: z.string().describe('Process ID of the pipeline run'),
  pipelineId: z.string().describe('Pipeline ID'),
  state: z.enum(['completed', 'failed']).describe('How the run ended'),
  stateReason: z.string().nullable().describe('Why the run ended in this state'),
  type: z.string().nullable().describe('Process type'),
  workspaceHandle: z.string().describe('Workspace handle'),
  ownerHandle: z.string().describe('User or organization handle'),
  ownerType: z.enum(['user', 'org']).describe('Owner type'),
  createdAt: z.string().nullable().describe('Start timestamp'),
  updatedAt: z.string().describe('Last update timestamp')
});
const workspaceSchema = z.object({
  handle: z.string().optional(),
  identity_id: z.string(),
  identity: z.object({ handle: z.string() }),
  workspace: z.object({ handle: z.string() }).nullish()
});
const processSchema = z.object({
  id: z.string(),
  pipeline_id: z.string(),
  state: outputSchema.shape.state,
  state_reason: z.string().nullish(),
  type: z.string().nullish(),
  created_at: z.string().nullish(),
  updated_at: z.string()
});
const stateSchema = z.object({
  start: z.number(),
  since: z.number(),
  seen: z.array(z.object({ key: z.string(), at: z.number() }))
});

let readAll = async (
  read: (nextToken?: string) => Promise<{ items: unknown[]; nextToken?: string }>
) => {
  let items: unknown[] = [];
  let tokens = new Set<string>();
  let token: string | undefined;
  do {
    let response = await read(token);
    items.push(...response.items);
    token = response.nextToken;
    assertNewPageToken(tokens, token, () =>
      createApiServiceError('Turbot Pipes repeated a page token.')
    );
  } while (token);
  return items;
};

export let pipelineRunEvents = triggerGroup(spec, {
  key: 'pipeline_run_events',
  name: 'Pipeline Run Events',
  eventSchema: outputSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let now = Date.now();
      if (ctx.input.state == null) {
        return { events: [], updatedState: { start: now, since: now, seen: [] } };
      }
      let state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'The saved Turbot Pipes pipeline run checkpoint is invalid.'
      );
      let from = Math.max(state.start, state.since - overlap);
      let where = `pipeline_id is not null and state in ('completed', 'failed') and updated_at > '${new Date(from).toISOString()}'`;
      let client = Client.fromContext(ctx);
      let workspaces = await readAll(token => client.listActorWorkspaceRecords(token));

      let seen = new Set(state.seen.map(entry => entry.key));
      let fresh: { key: string; at: number }[] = [];
      let events: { payload: z.infer<typeof outputSchema>; idempotencyKey: string }[] = [];
      for (let item of workspaces) {
        let parsed = workspaceSchema.safeParse(item);
        if (!parsed.success) continue;
        let workspaceHandle = parsed.data.workspace?.handle ?? parsed.data.handle;
        if (!workspaceHandle) continue;
        let ownerHandle = parsed.data.identity.handle;
        let ownerType = parsed.data.identity_id.startsWith('o_')
          ? ('org' as const)
          : ('user' as const);
        let processes: unknown[];
        try {
          processes = await readAll(nextToken =>
            client.listProcessRecords(ownerType, ownerHandle, workspaceHandle, {
              where,
              nextToken
            })
          );
        } catch (error) {
          // One workspace without process access must not stop the others.
          let status = getUpstreamErrorStatus(error);
          if (status !== 403 && status !== 404) throw error;
          ctx.warn('turbot_pipes_workspace_skipped');
          continue;
        }
        for (let record of processes) {
          let run = processSchema.safeParse(record);
          if (!run.success) continue;
          let key = seenEntryKey(run.data.id);
          if (seen.has(key)) continue;
          seen.add(key);
          fresh.push({ key, at: Date.parse(run.data.updated_at) });
          events.push({
            idempotencyKey: run.data.id,
            payload: {
              processId: run.data.id,
              pipelineId: run.data.pipeline_id,
              state: run.data.state,
              stateReason: run.data.state_reason ?? null,
              type: run.data.type ?? null,
              workspaceHandle,
              ownerHandle,
              ownerType,
              createdAt: run.data.created_at ?? null,
              updatedAt: run.data.updated_at
            }
          });
        }
      }
      return {
        events,
        updatedState: {
          start: state.start,
          since: now,
          seen: pruneSeenEntries([...state.seen, ...fresh], {
            cutoff: now - overlap,
            maxEntries: 5000
          })
        }
      };
    }
  })
  .build();

export let pipelineRunFinished = SlateTrigger.create(spec, {
  key: 'pipeline_run_finished',
  name: 'Pipeline Run Finished',
  description: 'Triggers when a pipeline run completes or fails in any accessible workspace.'
})
  .triggerGroup(pipelineRunEvents)
  .input(outputSchema)
  .output(outputSchema)
  .eventAttributes(['state', 'pipelineId'])
  .matches(payload => outputSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: `pipeline_run.${input.state}`,
    id: input.processId,
    output: input
  }))
  .build();
