import { parseWithServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { cloudflareWorkersServiceError } from '../lib/errors';
import { createClient } from '../lib/helpers';
import { spec } from '../spec';

const pageSize = 100;
const pageBudget = 4;
const settleMs = 60_000;
const accountIdSchema = z.string().regex(/^[a-f0-9]{32}$/i);
const scriptNameSchema = z
  .string()
  .regex(/^[a-z0-9_][a-z0-9_-]*$/)
  .max(255);
const selectionSchema = z.object({
  scriptName: scriptNameSchema.describe('Worker name from List Workers.')
});
const deploymentSchema = z.object({
  id: z.uuid(),
  created_on: z.iso.datetime({ offset: true }),
  source: z.string(),
  strategy: z.literal('percentage'),
  versions: z.array(z.object({ version_id: z.uuid(), percentage: z.number().min(0).max(100) }))
});
const pageSchema = z.object({
  success: z.literal(true),
  result: z.object({ deployments: z.array(deploymentSchema).max(pageSize) }),
  result_info: z
    .object({
      page: z.int().positive().optional(),
      per_page: z.int().min(1).max(pageSize).optional(),
      total_pages: z.int().nonnegative().optional()
    })
    .optional()
});
const instant = z.int().min(0).max(8_640_000_000_000_000);
const stateSchema = z.object({
  accountId: accountIdSchema,
  scriptName: scriptNameSchema,
  since: instant,
  resume: z.object({ until: instant, page: z.int().min(2) }).optional()
});
const outputSchema = z.object({
  accountId: accountIdSchema,
  scriptName: scriptNameSchema,
  deploymentId: z.uuid(),
  createdAt: z.iso.datetime({ offset: true }),
  source: z.string(),
  strategy: z.literal('percentage'),
  versions: z.array(z.object({ versionId: z.uuid(), percentage: z.number() }))
});
const eventSchema = outputSchema.extend({ kind: z.literal('worker.deployment.created') });
type DeploymentEvent = z.infer<typeof eventSchema>;
const eventId = (e: DeploymentEvent) => `${e.accountId}:${e.scriptName}:${e.deploymentId}`;

export let workerDeployments = triggerGroup(spec, {
  key: 'worker_deployments',
  name: 'Worker Deployments',
  description: 'Checks deployment history for a selected Worker.',
  selectionSchema,
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { scriptName } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a Worker to watch.'
      );
      const accountId = parseWithServiceError(
        accountIdSchema,
        ctx.config.accountId,
        'Configure a valid Cloudflare account ID.'
      ).toLowerCase();
      const identity = { accountId, scriptName };
      const previous = parseWithServiceError(
        stateSchema.nullable(),
        ctx.input.state,
        'Worker deployment checkpoint is invalid.'
      );
      if (
        previous &&
        (previous.accountId !== accountId || previous.scriptName !== scriptName)
      ) {
        throw cloudflareWorkersServiceError(
          'The deployment checkpoint belongs to a different Worker.'
        );
      }

      const client = createClient(ctx);
      const now = Date.now();
      const readPage = async (since: number, until: number, page: number) =>
        parseWithServiceError(
          pageSchema,
          await client.listDeploymentPage(scriptName, {
            since: new Date(since).toISOString(),
            until: new Date(until).toISOString(),
            page,
            per_page: pageSize
          }),
          'Cloudflare returned an invalid Worker deployment page.'
        );
      if (!previous) {
        await readPage(now - settleMs, now, 1);
        return { events: [], updatedState: { ...identity, since: now } };
      }

      const until = previous.resume?.until ?? now - settleMs;
      if (previous.resume && until <= previous.since) {
        throw cloudflareWorkersServiceError(
          'The Worker deployment continuation has an invalid time window.'
        );
      }
      if (until <= previous.since) return { events: [] };

      const events = new Map<string, { payload: DeploymentEvent; idempotencyKey: string }>();
      let page = previous.resume?.page ?? 1;
      for (let i = 0; i < pageBudget; i++, page++) {
        const { result, result_info: info } = await readPage(previous.since, until, page);
        if (info?.page !== undefined && info.page !== page) {
          throw cloudflareWorkersServiceError(
            'Cloudflare returned a different deployment page.'
          );
        }
        for (const deployment of result.deployments) {
          const created = Date.parse(deployment.created_on);
          // Both provider bounds are inclusive; each completed window owns only its lower bound.
          if (created < previous.since || created >= until) continue;
          const payload: DeploymentEvent = {
            ...identity,
            kind: 'worker.deployment.created',
            deploymentId: deployment.id,
            createdAt: deployment.created_on,
            source: deployment.source,
            strategy: deployment.strategy,
            versions: deployment.versions.map(v => ({
              versionId: v.version_id,
              percentage: v.percentage
            }))
          };
          const id = eventId(payload);
          events.set(id, { payload, idempotencyKey: id });
        }
        const more =
          info?.total_pages !== undefined
            ? page < info.total_pages
            : result.deployments.length >= (info?.per_page ?? pageSize);
        if (!more)
          return { events: [...events.values()], updatedState: { ...identity, since: until } };
      }
      return {
        events: [...events.values()],
        updatedState: { ...identity, since: previous.since, resume: { until, page } }
      };
    }
  })
  .routingMatchers(async ctx => [{ accountId: ctx.config.accountId.toLowerCase() }])
  .build();

export let workerDeploymentCreated = SlateTrigger.create(spec, {
  key: 'worker_deployment_created',
  name: 'Worker Deployment Created',
  description: 'Triggers when Cloudflare records a new deployment for the selected Worker.'
})
  .triggerGroup(workerDeployments)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['accountId', 'scriptName', 'deploymentId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { kind, ...output } }) => ({
    type: kind,
    id: eventId({ kind, ...output }),
    output
  }))
  .build();
