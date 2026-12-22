import {
  buildApiServiceError,
  createApiServiceError,
  parseWithServiceError,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { AzureDevOpsClient } from '../lib/client';
import { spec } from '../spec';

const dateSchema = z.iso.datetime({ offset: true });
const cursorSchema = z.string().min(1).max(2048);
const scopeSchema = z.object({
  organization: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9-]*$/i)
    .transform(value => value.toLowerCase()),
  project: z.string().trim().max(256).optional()
});
const stateSchema = z.object({
  organization: z.string(),
  project: z.string(),
  startedAt: dateSchema,
  continuationToken: cursorSchema.optional()
});
const batchSchema = z.object({
  values: z
    .array(
      z.object({
        id: z.number().int().positive(),
        rev: z.number().int().positive(),
        fields: z.object({
          'System.Title': z.string(),
          'System.State': z.string(),
          'System.TeamProject': z.string().min(1),
          'System.WorkItemType': z.string(),
          'System.ChangedDate': dateSchema
        })
      })
    )
    .max(200),
  continuationToken: cursorSchema.optional(),
  nextLink: z.string().max(8192).optional(),
  isLastBatch: z.boolean()
});

export const workItemEventSchema = z.object({
  organization: z.string(),
  project: z.string(),
  workItemId: z.number().int().positive(),
  revision: z.number().int().positive(),
  title: z.string(),
  state: z.string(),
  workItemType: z.string(),
  changedAt: dateSchema
});

export const workItemEventId = (event: z.infer<typeof workItemEventSchema>) =>
  `${event.organization}:${event.workItemId}:${event.revision}`;

const parseScope = (config: unknown) =>
  parseWithServiceError(scopeSchema, config, 'Configure a valid Azure DevOps organization.');

const scopeKey = ({ organization, project }: z.infer<typeof scopeSchema>) => ({
  organization,
  project: project?.toLowerCase() ?? ''
});

// Microsoft's examples sometimes provide the watermark only in nextLink. Extract the
// token, never follow the URL: requests stay pinned to the configured scope and API version.
const nextToken = (batch: z.infer<typeof batchSchema>) => {
  if (batch.continuationToken) return batch.continuationToken;
  if (!batch.nextLink) return undefined;
  try {
    let token = cursorSchema.safeParse(
      new URL(batch.nextLink).searchParams.get('continuationToken')
    );
    if (token.success) return token.data;
  } catch {
    // Report the same unusable-watermark error for malformed links.
  }
  throw createApiServiceError(
    'Azure DevOps returned an invalid work item revision watermark.'
  );
};

const PAGE_BUDGET = 5;

export const workItemEvents = triggerGroup(spec, {
  key: 'work_item_events',
  name: 'Work Item Events',
  description: 'Watch new and updated Azure Boards work items.',
  eventSchema: workItemEventSchema
})
  .routingMatchers(async ctx => [scopeKey(parseScope(ctx.config))])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let config = parseScope(ctx.config);
      let scope = scopeKey(config);
      let previous =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid saved Azure DevOps work item checkpoint.'
            );
      if (
        previous &&
        (previous.organization !== scope.organization || previous.project !== scope.project)
      ) {
        previous = null;
      }

      // Activation does not replay the backlog. Save this boundary even if the feed is empty.
      if (!previous)
        return { events: [], updatedState: { ...scope, startedAt: new Date().toISOString() } };

      let client = new AzureDevOpsClient({
        token: ctx.auth.token,
        organization: config.organization
      });
      let continuationToken = previous.continuationToken;
      let seenTokens = new Set(continuationToken ? [continuationToken] : []);
      let events = new Map<
        string,
        { payload: z.infer<typeof workItemEventSchema>; idempotencyKey: string }
      >();

      for (let page = 0; page < PAGE_BUDGET; page++) {
        let response = await client
          .listWorkItemRevisions(
            config.project || undefined,
            continuationToken ? { continuationToken } : { startDateTime: previous.startedAt }
          )
          .catch(error => {
            throw buildApiServiceError(error, {
              providerLabel: 'Azure DevOps',
              operation: 'list work item revisions',
              reason: 'azure_devops_work_item_poll_failed'
            });
          });
        let batch = parseWithServiceError(
          batchSchema,
          response,
          'Azure DevOps returned invalid work item revisions.'
        );
        let next = nextToken(batch);
        if (
          (!next && (batch.values.length || !batch.isLastBatch)) ||
          (next &&
            seenTokens.has(next) &&
            !(batch.isLastBatch && !batch.values.length && next === continuationToken))
        ) {
          throw createApiServiceError(
            'Azure DevOps did not advance the work item revision watermark.'
          );
        }

        for (let item of batch.values) {
          let fields = item.fields;
          if (Date.parse(fields['System.ChangedDate']) <= Date.parse(previous.startedAt))
            continue;
          let payload = {
            organization: config.organization,
            project: fields['System.TeamProject'],
            workItemId: item.id,
            revision: item.rev,
            title: fields['System.Title'],
            state: fields['System.State'],
            workItemType: fields['System.WorkItemType'],
            changedAt: fields['System.ChangedDate']
          };
          let idempotencyKey = workItemEventId(payload);
          events.set(idempotencyKey, { payload, idempotencyKey });
        }

        if (next) {
          continuationToken = next;
          seenTokens.add(next);
        }
        if (batch.isLastBatch) break;
        if (page === PAGE_BUDGET - 1) {
          // Each consumed provider batch ends at an exact watermark, even during backlog catch-up.
          ctx.warn({
            reason: 'azure_devops_work_item_poll_page_budget',
            message:
              'Work item revisions will continue from the saved watermark on the next poll.'
          });
        }
      }

      return {
        events: [...events.values()],
        updatedState: { ...previous, continuationToken }
      };
    }
  })
  .build();
