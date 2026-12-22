import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const window = 6 * 24 * 3_600_000;
const maxDeploymentPages = 5;
const maxProjects = 30;
const finished = ['completed', 'failed'];
const text = z.string().nullish();
const deployment = z.object({
  identifier: z.string(),
  status: text,
  branch: text,
  deployer: text,
  end_revision: z.object({ ref: text }).nullish(),
  timestamps: z.object({ queued_at: text, started_at: text, completed_at: text }).nullish()
});
const pageSchema = z.object({
  records: z.array(deployment),
  pagination: z.object({ total_pages: z.number().nullish() }).nullish()
});
const projectsSchema = z.array(z.object({ permalink: z.string(), name: text }));
const outputSchema = z.object({
  deploymentId: z.string(),
  projectPermalink: z.string(),
  projectName: z.string().nullable(),
  status: z.string(),
  branch: z.string().nullable(),
  deployer: z.string().nullable(),
  revision: z.string().nullable(),
  finishedAt: z.string()
});
const stateSchema = z.object({
  startedAt: z.number(),
  offset: z.number().int().nonnegative(),
  seen: z.array(z.tuple([z.string(), z.number()]))
});
const queuedAt = (record: z.infer<typeof deployment> | undefined) =>
  Date.parse(record?.timestamps?.queued_at ?? '');

export const deploymentEvents = triggerGroup(spec, {
  key: 'deployment_events',
  name: 'Deployment Events',
  eventSchema: outputSchema
})
  .routingMatchers(async ctx => [
    { connection: seenEntryKey(`${ctx.config.accountName}:${ctx.auth.token}`) }
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const now = Date.now();
      if (ctx.input.state == null)
        return { events: [], updatedState: { startedAt: now, offset: 0, seen: [] } };
      const state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'The saved DeployHQ deployment checkpoint is invalid.'
      );
      const client = new Client({ ...ctx.auth, accountName: ctx.config.accountName });
      const projects = parseWithServiceError(
        projectsSchema,
        await client.listProjects(),
        'DeployHQ returned an invalid project list.'
      );
      // Larger accounts are checked in rotating batches across polls.
      const offset = state.offset < projects.length ? state.offset : 0;
      const batch = projects.slice(offset, offset + maxProjects);
      const seen = new Map(state.seen);
      const events: { payload: z.infer<typeof outputSchema>; idempotencyKey: string }[] = [];
      for (const project of batch) {
        const read = async (page: number) =>
          parseWithServiceError(
            pageSchema,
            await client.listDeploymentRecords(project.permalink, { page }),
            'DeployHQ returned an invalid deployment list.'
          );
        const first = await read(1);
        const lastPage = first.pagination?.total_pages ?? 1;
        // The list order is undocumented; read from the end if it is oldest first.
        const oldestFirst =
          lastPage > 1 && queuedAt(first.records[0]) < queuedAt(first.records.at(-1));
        const cutoff = Math.max(state.startedAt, now - window) - 24 * 3_600_000;
        const records: z.infer<typeof deployment>[] = [];
        for (let index = 0; index < Math.min(lastPage, maxDeploymentPages); index++) {
          const page = oldestFirst ? lastPage - index : index + 1;
          const batch = page === 1 ? first.records : (await read(page)).records;
          records.push(...batch);
          if (batch.some(record => queuedAt(record) < cutoff)) break;
        }
        for (const record of records) {
          const status = record.status;
          if (!status || !finished.includes(status)) continue;
          const times = record.timestamps;
          const finishedAt = times?.completed_at ?? times?.started_at ?? times?.queued_at;
          const at = Date.parse(finishedAt ?? '');
          const key = `${project.permalink}:${record.identifier}:${status}`;
          if (!finishedAt || !(at > state.startedAt && at >= now - window) || seen.has(key))
            continue;
          seen.set(key, at);
          events.push({
            idempotencyKey: key,
            payload: {
              deploymentId: record.identifier,
              projectPermalink: project.permalink,
              projectName: project.name ?? null,
              status,
              branch: record.branch ?? null,
              deployer: record.deployer ?? null,
              revision: record.end_revision?.ref ?? null,
              finishedAt
            }
          });
        }
      }
      return {
        events,
        updatedState: {
          startedAt: state.startedAt,
          offset: offset + batch.length,
          seen: [...seen].filter(([, at]) => at >= now - window)
        }
      };
    }
  })
  .build();

export const deploymentFinished = SlateTrigger.create(spec, {
  key: 'deployment_finished',
  name: 'Deployment Finished',
  description: 'Occurs when a deployment completes or fails.'
})
  .triggerGroup(deploymentEvents)
  .input(outputSchema)
  .output(outputSchema)
  .eventAttributes(['projectPermalink', 'status'])
  .matches(payload => outputSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: `deployment.${input.status}`,
    id: `${input.deploymentId}:${input.status}`,
    output: input
  }))
  .build();
