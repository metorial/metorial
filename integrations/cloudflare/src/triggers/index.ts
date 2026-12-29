import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

let accountIdSchema = z.string().regex(/^[a-f0-9]{32}$/);
let projectNameSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]*$/)
  .max(128);
let identity = z.string().min(1).max(128);
let date = z.iso.datetime({ offset: true, local: true });
let epoch = (value: string) =>
  Date.parse(/(?:Z|[+-]\d\d:\d\d)$/.test(value) ? value : `${value}Z`);
let selectionSchema = z.object({
  accountId: accountIdSchema.describe('Account ID returned by List Accounts.'),
  projectName: projectNameSchema.describe(
    'Pages project name returned by List Projects in Manage Pages.'
  )
});
let projectSchema = z.object({ id: identity, name: projectNameSchema });
let deploymentSchema = z.object({
  id: identity,
  project_id: identity,
  project_name: projectNameSchema,
  environment: z.enum(['production', 'preview']),
  url: z.string().nullish(),
  is_skipped: z.boolean().optional(),
  latest_stage: z.object({ name: z.string(), status: z.string(), ended_on: date.nullable() }),
  deployment_trigger: z
    .object({
      metadata: z
        .object({ branch: z.string().nullish(), commit_hash: z.string().nullish() })
        .nullish()
    })
    .nullish()
});
let pageSchema = z.object({
  result: z.array(deploymentSchema).max(25),
  result_info: z
    .object({
      page: z.number().int().optional(),
      total_pages: z.number().int().nonnegative().optional(),
      total_count: z.number().int().nonnegative().optional()
    })
    .optional()
});
let eventSchema = z.object({
  accountId: accountIdSchema,
  projectId: identity,
  projectName: projectNameSchema,
  deploymentId: identity,
  status: z.enum(['succeeded', 'failed']),
  environment: deploymentSchema.shape.environment,
  completedAt: z.iso.datetime(),
  stage: z.string(),
  url: z.string().nullable(),
  branch: z.string().nullable(),
  commitHash: z.string().nullable()
});
let eventId = (event: z.infer<typeof eventSchema>) =>
  `${event.accountId}:${event.projectId}:${event.deploymentId}:${event.status}`;
let stateSchema = z.object({ reported: z.array(z.string()) }).nullish();
let pageBudget = 10;
let windowMs = 60 * 60 * 1000;

export let pagesDeploymentEvents = triggerGroup(spec, {
  key: 'pages_deployment_events',
  name: 'Pages Deployment Events',
  description: 'Checks recent deployments of a selected Pages project every 15 minutes.',
  selectionSchema,
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let { accountId, projectName } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Choose a Cloudflare account and Pages project.'
      );
      let reported = new Set(
        parseWithServiceError(
          stateSchema,
          ctx.input.state,
          'Invalid saved Pages deployment checkpoint.'
        )?.reported
      );
      let client = new Client(ctx.auth);
      let project = parseWithServiceError(
        projectSchema,
        (await client.getPagesProject(accountId, projectName)).result,
        'Cloudflare returned an invalid Pages project.'
      );
      if (project.name !== projectName)
        throw createApiServiceError('The selected Pages project no longer matches.');
      let now = Date.now();
      let events = new Map<
        string,
        { payload: z.infer<typeof eventSchema>; idempotencyKey: string }
      >();

      // This is a fixed recent-window observer, not a cursor over the project history.
      // Page order beyond the scanned prefix and historical coverage are not guaranteed.
      for (let page = 1; page <= pageBudget; page++) {
        let response = parseWithServiceError(
          pageSchema,
          await client.listPagesDeployments(accountId, projectName, { page, perPage: 25 }),
          'Cloudflare returned an invalid Pages deployment page.'
        );
        if (response.result_info?.page !== undefined && response.result_info.page !== page) {
          throw createApiServiceError('Cloudflare returned the wrong Pages deployment page.');
        }
        for (let deployment of response.result) {
          if (
            deployment.project_id !== project.id ||
            deployment.project_name !== projectName
          ) {
            throw createApiServiceError(
              'A deployment belongs to a different Cloudflare Pages project.'
            );
          }
          let stage = deployment.latest_stage;
          let status: z.infer<typeof eventSchema>['status'] | null =
            stage.status === 'failure'
              ? 'failed'
              : stage.name === 'deploy' && stage.status === 'success'
                ? 'succeeded'
                : null;
          if (!status || deployment.is_skipped || !stage.ended_on) continue;
          let at = epoch(stage.ended_on);
          if (!Number.isFinite(at) || at < now - windowMs || at > now) continue;
          let payload = {
            accountId,
            projectId: project.id,
            projectName,
            deploymentId: deployment.id,
            status,
            environment: deployment.environment,
            completedAt: new Date(at).toISOString(),
            stage: stage.name,
            url: deployment.url ?? null,
            branch: deployment.deployment_trigger?.metadata?.branch ?? null,
            commitHash: deployment.deployment_trigger?.metadata?.commit_hash ?? null
          } satisfies z.infer<typeof eventSchema>;
          let idempotencyKey = eventId(payload);
          events.set(idempotencyKey, { payload, idempotencyKey });
        }
        let info = response.result_info;
        let hasNext =
          info?.total_pages !== undefined
            ? page < info.total_pages
            : info?.total_count !== undefined
              ? page * 25 < info.total_count
              : response.result.length === 25;
        if (!hasNext) break;
        if (page === pageBudget) {
          ctx.warn({
            reason: 'cloudflare_pages_poll_page_limit',
            message: 'Checked only the first 250 Pages deployments.'
          });
        }
      }
      // Checks overlap, so leave out the outcomes that the previous check already returned.
      return {
        events: [...events.values()].filter(event => !reported.has(event.idempotencyKey)),
        updatedState: { reported: [...events.keys()] }
      };
    }
  })
  .routingMatchers(async ctx => {
    let response = await new Client(ctx.auth).listAccounts({ perPage: 50, page: 1 });
    let accounts = parseWithServiceError(
      z.array(z.object({ id: accountIdSchema })),
      response.result,
      'Cloudflare returned an invalid account list.'
    );
    return [...new Set(accounts.map(account => account.id))].map(accountId => ({ accountId }));
  })
  .build();

let declare = (
  status: 'succeeded' | 'failed',
  key: string,
  name: string,
  description: string
) => {
  let inputSchema = eventSchema.extend({ status: z.literal(status) });
  return SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(pagesDeploymentEvents)
    .input(inputSchema)
    .output(eventSchema)
    .eventAttributes(['accountId', 'projectId', 'deploymentId', 'status', 'environment'])
    .matches(payload => inputSchema.safeParse(payload).success)
    .map(async ({ input }) => ({
      type: `pages.deployment.${status}`,
      id: eventId(input),
      output: input
    }))
    .build();
};

export let pagesDeploymentSucceeded = declare(
  'succeeded',
  'pages_deployment_succeeded',
  'Pages Deployment Succeeded',
  'A Pages deployment finished successfully.'
);
export let pagesDeploymentFailed = declare(
  'failed',
  'pages_deployment_failed',
  'Pages Deployment Failed',
  'A Pages deployment failed in one of its stages.'
);
