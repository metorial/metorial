import {
  assertNewPageToken,
  buildApiServiceError,
  createApiServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { googleCloudFunctionsActionScopes } from '../scopes';
import { spec } from '../spec';

const PAGE_SIZE = 100;
const PAGES_PER_POLL = 4;
const SETTLE_MS = 2 * 60_000;
const metadataType = 'type.googleapis.com/google.cloud.functions.v2.OperationMetadata';
const operationName = z
  .string()
  .regex(/^projects\/[^/]+\/locations\/[^/]+\/operations\/[^/]+$/);
const functionName = z.string().regex(/^projects\/[^/]+\/locations\/[^/]+\/functions\/[^/]+$/);
const timestamp = z.iso.datetime({ offset: true });
const errorSchema = z.object({
  code: z.number().int().optional(),
  message: z.string().optional()
});
const actionSchema = z.enum(['create', 'update', 'delete']);
const output = z.object({
  operationName,
  functionName,
  action: actionSchema,
  status: z.enum(['succeeded', 'failed', 'canceled']),
  completedAt: timestamp,
  error: errorSchema.optional()
});
const pageToken = z.string().min(1).max(8192);
const pageSchema = z.object({
  operations: z
    .array(
      z.object({
        name: z.string(),
        done: z.boolean().optional(),
        metadata: z
          .object({
            '@type': z.string().optional(),
            target: z.string().optional(),
            verb: z.string().optional(),
            operationType: z.string().optional(),
            endTime: timestamp.optional()
          })
          .optional(),
        error: errorSchema.optional()
      })
    )
    .max(PAGE_SIZE)
    .optional(),
  unreachable: z.array(z.string()).optional(),
  nextPageToken: z.union([pageToken, z.literal('')]).optional()
});
const stateSchema = z.object({
  projectId: z.string(),
  region: z.string(),
  since: z.number().int().nonnegative(),
  scan: z
    .object({
      until: z.number().int().nonnegative(),
      tokens: z.array(pageToken).min(1).max(8)
    })
    .optional()
});
const invalid = (message: string) =>
  createApiServiceError(message, { reason: 'google_cloud_functions_operations_poll_invalid' });
const eventId = (name: string) => `${name}:completed`;
const actionFrom = (metadata: { operationType?: string; verb?: string }) => {
  switch (metadata.operationType) {
    case 'CREATE_FUNCTION':
      return 'create';
    case 'UPDATE_FUNCTION':
      return 'update';
    case 'DELETE_FUNCTION':
      return 'delete';
    case undefined:
    case 'OPERATIONTYPE_UNSPECIFIED': {
      const verb = actionSchema.safeParse(metadata.verb);
      return verb.success ? verb.data : undefined;
    }
    default:
      return undefined;
  }
};

export const functionOperationEvents = triggerGroup(spec, {
  key: 'function_operation_events',
  name: 'Function Operation Events',
  description: 'Watch completed Cloud Functions API v2 create, update and delete operations.',
  eventSchema: output
})
  .routingMatchers(async ctx => [
    { projectId: ctx.config.projectId, region: ctx.config.region }
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { projectId, region } = ctx.config;
      if (region === '-')
        throw invalid('Configure one Google Cloud region to watch functions.');
      const client = new Client({ token: ctx.auth.token, projectId, region });
      const saved = stateSchema.safeParse(ctx.input.state);
      if (ctx.input.state != null && !saved.success)
        throw invalid('Invalid saved Cloud Functions polling state.');
      const now = Date.now();
      if (!saved.success || saved.data.projectId !== projectId || saved.data.region !== region)
        return { events: [], updatedState: { projectId, region, since: now } };

      const { since, scan } = saved.data;
      if (scan && scan.until <= since)
        throw invalid('Invalid saved Cloud Functions scan window.');
      const until = scan?.until ?? now - SETTLE_MS;
      if (until <= since) return { events: [] };
      const events = new Map<string, z.infer<typeof output>>();
      const tokens = new Set(scan?.tokens);
      let next = scan?.tokens.at(-1);
      for (let i = 0; i < PAGES_PER_POLL; i++) {
        // The API documents neither a completion-time filter nor a sort order.
        const page = pageSchema.safeParse(
          await client.listOperations(undefined, PAGE_SIZE, next).catch(error => {
            throw buildApiServiceError(error, {
              providerLabel: 'Google Cloud Functions',
              operation: 'list operations',
              reason: 'google_cloud_functions_operations_poll_failed'
            });
          })
        );
        if (!page.success || page.data.unreachable?.length)
          throw invalid(
            'Google Cloud Functions returned an invalid or incomplete operations page.'
          );
        for (const operation of page.data.operations ?? []) {
          const metadata = operation.metadata;
          if (!operation.done || metadata?.['@type'] !== metadataType) continue;
          const action = actionFrom(metadata);
          if (!action) continue;
          const name = operationName.safeParse(operation.name);
          const target = functionName.safeParse(metadata.target);
          if (!name.success || !target.success || !metadata.endTime) {
            ctx.warn('google_cloud_functions_operation_skipped');
            continue;
          }
          // The project-scoped API may return a numeric project alias in a resource name.
          const inScope = (resource: string) => {
            const [, project, , location] = resource.split('/');
            return (
              location === region && (project === projectId || /^\d+$/.test(project ?? ''))
            );
          };
          if (!inScope(name.data) || !inScope(target.data))
            throw invalid(
              'Google Cloud Functions returned an operation outside the connected project or region.'
            );
          const completed = Date.parse(metadata.endTime);
          if (completed < since || completed >= until) continue;
          const error = operation.error;
          events.set(eventId(name.data), {
            operationName: name.data,
            functionName: target.data,
            action,
            completedAt: metadata.endTime,
            status: error?.code === 1 ? 'canceled' : error ? 'failed' : 'succeeded',
            error
          });
        }
        next = page.data.nextPageToken || undefined;
        if (!next) break;
        assertNewPageToken(tokens, next, () =>
          invalid('Cloud Functions repeated an operations page token.')
        );
      }

      return {
        events: [...events].map(([idempotencyKey, payload]) => ({ idempotencyKey, payload })),
        updatedState: next
          ? { projectId, region, since, scan: { until, tokens: [...tokens].slice(-8) } }
          : { projectId, region, since: until }
      };
    }
  })
  .build();

export const functionOperationCompleted = SlateTrigger.create(spec, {
  key: 'function_operation_completed',
  name: 'Function Operation Completed',
  description:
    'A Cloud Functions API v2 create, update or delete operation reached a final result.'
})
  .scopes(googleCloudFunctionsActionScopes.getOperation)
  .triggerGroup(functionOperationEvents)
  .input(output)
  .output(output)
  .eventAttributes(['operationName', 'functionName', 'action', 'status'])
  .matches(value => output.safeParse(value).success)
  .map(async ctx => ({
    type: 'function_operation.completed',
    id: eventId(ctx.input.operationName),
    output: ctx.input
  }))
  .build();
