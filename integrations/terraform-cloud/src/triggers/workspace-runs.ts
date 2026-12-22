import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { normalizeBaseUrl } from '../lib/contracts';
import { spec } from '../spec';

const workspaceId = z.string().regex(/^ws-[A-Za-z0-9]+$/);
const selection = z.object({
  workspaceId: workspaceId.describe('Workspace ID from List Workspaces.')
});
const successful = ['applied', 'planned_and_finished'] as const;
const unsuccessful = ['errored', 'canceled', 'force_canceled', 'discarded'] as const;
const statuses = [...successful, ...unsuccessful] as const;
const statusSchema = z.enum(statuses);
const runId = z.string().regex(/^run-[A-Za-z0-9]+$/);
const output = selection.extend({
  runId,
  status: statusSchema,
  createdAt: z.iso.datetime({ offset: true }),
  message: z.string().nullable()
});
const pageSize = 100;
const pageBudget = 3;
const seenLimit = 1000;
const stateSchema = selection.extend({
  baseUrl: z.string(),
  seen: z.array(runId).max(seenLimit)
});
const runPage = z.object({
  data: z
    .array(
      z.object({
        id: runId,
        attributes: z.object({
          'created-at': z.iso.datetime({ offset: true }),
          'plan-only': z.boolean().optional(),
          status: z.string(),
          message: z.string().nullish()
        }),
        relationships: z
          .object({
            workspace: z.object({ data: z.object({ id: workspaceId }).optional() }).optional()
          })
          .optional()
      })
    )
    .max(pageSize),
  meta: z.object({
    pagination: z.object({
      'current-page': z.number().int().positive(),
      'total-pages': z.number().int().nonnegative()
    })
  })
});
const pollError = (message: string) =>
  createApiServiceError(message, { reason: 'terraform_cloud_run_poll_invalid' });
const eventId = (event: z.infer<typeof output>) =>
  `${event.workspaceId}:${event.runId}:${event.status}`;
const runBaseUrl = (authUrl: string | undefined, legacyUrl: unknown) =>
  normalizeBaseUrl(authUrl ?? (typeof legacyUrl === 'string' ? legacyUrl : undefined));

// HCP Terraform verifies a webhook before enabling it. An automatic receive URL
// is only active once registration has returned; poll the authenticated Runs API.
// https://developer.hashicorp.com/terraform/cloud-docs/api-docs/run#list-runs-in-a-workspace
export const workspaceRuns = triggerGroup(spec, {
  key: 'workspace_runs',
  name: 'Workspace Runs',
  description:
    'Watch completed and terminated non-speculative runs in a selected HCP Terraform workspace.',
  selectionSchema: selection,
  eventSchema: output
})
  .routingMatchers(async ({ auth, config }) => [
    {
      apiBase: runBaseUrl(auth.baseUrl, config.baseUrl),
      credentialId: createHash('sha256').update(auth.token).digest('hex')
    }
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { auth, config, input } = ctx;
      const selected = parseWithServiceError(
        selection,
        input.selection,
        'Select an HCP Terraform workspace.'
      );
      const baseUrl = runBaseUrl(auth.baseUrl, config.baseUrl);
      const saved =
        input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              input.state,
              'Invalid HCP Terraform run checkpoint.'
            );
      if (saved && (saved.baseUrl !== baseUrl || saved.workspaceId !== selected.workspaceId))
        throw pollError(
          'The run checkpoint belongs to a different Terraform workspace or instance.'
        );
      const client = new Client({ token: auth.token, baseUrl });
      const current = new Map<string, z.infer<typeof output>>();
      for (let pageNumber = 1; pageNumber <= pageBudget; pageNumber++) {
        const page = parseWithServiceError(
          runPage,
          await client.listRuns(selected.workspaceId, {
            pageNumber,
            pageSize,
            // Omitting filter[operation] excludes speculative plans in the Runs API.
            status: statuses.join(',')
          }),
          'HCP Terraform returned an invalid run page.'
        );
        const total = page.meta.pagination['total-pages'];
        if (
          page.meta.pagination['current-page'] !== pageNumber ||
          (total < pageNumber && page.data.length > 0)
        )
          throw pollError('HCP Terraform returned unexpected run pagination.');
        for (const row of page.data) {
          const returnedWorkspace = row.relationships?.workspace?.data?.id;
          if (returnedWorkspace && returnedWorkspace !== selected.workspaceId)
            throw pollError('HCP Terraform returned a run for a different workspace.');
          if (row.attributes['plan-only'] === true) continue;
          const status = statusSchema.safeParse(row.attributes.status);
          if (!status.success) continue;
          current.set(row.id, {
            ...selected,
            runId: row.id,
            status: status.data,
            createdAt: row.attributes['created-at'],
            message: row.attributes.message ?? null
          });
        }
        if (pageNumber >= total) break;
        if (pageNumber === pageBudget)
          ctx.warn({
            message: 'Only the first 300 terminal runs are watched in this workspace.',
            reason: 'terraform_cloud_run_poll_history_limit'
          });
      }
      const seen = new Set(saved?.seen);
      const recentlySeen = new Set([...current.keys(), ...(saved?.seen ?? [])]);
      return {
        events: saved
          ? [...current.values()]
              .filter(payload => !seen.has(payload.runId))
              .reverse()
              .map(payload => ({ payload, idempotencyKey: eventId(payload) }))
          : [],
        updatedState: { ...selected, baseUrl, seen: [...recentlySeen].slice(0, seenLimit) }
      };
    }
  })
  .build();

const completed = output.extend({ status: z.enum(successful) });
const terminated = output.extend({ status: z.enum(unsuccessful) });

export const runCompleted = SlateTrigger.create(spec, {
  key: 'run_completed',
  name: 'Run Completed'
})
  .triggerGroup(workspaceRuns)
  .input(completed)
  .output(completed)
  .eventAttributes(['workspaceId', 'runId', 'status'])
  .matches(value => completed.safeParse(value).success)
  .map(async ({ input }) => ({ type: 'run.completed', id: eventId(input), output: input }))
  .build();

export const runTerminated = SlateTrigger.create(spec, {
  key: 'run_terminated',
  name: 'Run Terminated'
})
  .triggerGroup(workspaceRuns)
  .input(terminated)
  .output(terminated)
  .eventAttributes(['workspaceId', 'runId', 'status'])
  .matches(value => terminated.safeParse(value).success)
  .map(async ({ input }) => ({ type: 'run.terminated', id: eventId(input), output: input }))
  .build();
