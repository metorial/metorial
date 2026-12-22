import { assertNewPageToken, createApiServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { ComputeEngineClient } from '../lib/client';
import { computeEngineActionScopes } from '../scopes';
import { spec } from '../spec';

const PAGE_SIZE = 200;
const PAGES_PER_POLL = 4;
const DAY_MS = 24 * 60 * 60_000;
const SETTLE_MS = 2 * 60_000;
const timestamp = z.iso.datetime({ offset: true });
const operationId = z.string().regex(/^\d+$/);
const scopeSchema = z.string().regex(/^(global|(?:regions|zones)\/[a-z0-9-]+)$/);
const errorSchema = z.object({
  code: z.string().optional(),
  message: z.string().optional()
});
const output = z.object({
  projectId: z.string().min(1),
  scope: scopeSchema,
  operationId,
  operationName: z.string().min(1),
  operationType: z.string().min(1),
  targetLink: z.string().optional(),
  targetId: operationId.optional(),
  completedAt: timestamp,
  status: z.enum(['succeeded', 'failed']),
  errors: z.array(errorSchema).optional(),
  httpErrorStatusCode: z.number().int().optional()
});
const pageToken = z.string().min(1).max(8192);
const warning = z.object({ code: z.string() });
const pageSchema = z.object({
  items: z
    .record(
      scopeSchema,
      z.object({
        operations: z
          .array(
            z.object({
              id: operationId,
              name: z.string().min(1),
              status: z.enum(['PENDING', 'RUNNING', 'DONE']),
              endTime: timestamp.optional(),
              selfLink: z.string().min(1),
              operationType: z.string().min(1),
              targetLink: z.string().optional(),
              targetId: operationId.optional(),
              error: z.object({ errors: z.array(errorSchema).optional() }).optional(),
              httpErrorStatusCode: z.number().int().optional()
            })
          )
          .max(PAGE_SIZE)
          .optional(),
        warning: warning.optional()
      })
    )
    .optional(),
  warning: warning.optional(),
  unreachables: z.array(z.string()).optional(),
  nextPageToken: z.union([pageToken, z.literal('')]).optional()
});
const millis = z
  .number()
  .int()
  .nonnegative()
  .max(8.64e15 - DAY_MS);
const stateSchema = z.object({
  projectId: z.string(),
  since: millis,
  scan: z.object({ until: millis, tokens: z.array(pageToken).min(1).max(8) }).optional()
});

const invalid = (message: string) =>
  createApiServiceError(message, { reason: 'compute_engine_operations_poll_invalid' });
const eventId = ({ projectId, scope, operationId }: z.infer<typeof output>) =>
  `${projectId}/${scope}/${operationId}:completed`;
const utcDate = (time: number) => new Date(time).toISOString().slice(0, 10);
const incomplete = (value: z.infer<typeof warning> | undefined) =>
  value && value.code !== 'NO_RESULTS_ON_PAGE';
const opLinkPattern =
  /^https:\/\/(?:www\.googleapis\.com|compute\.googleapis\.com)\/compute\/v1\/projects\/([^/]+)\/(global|(?:zones|regions)\/[a-z0-9-]+)\/operations\/([^/]+)$/;

export const operationEvents = triggerGroup(spec, {
  key: 'operation_events',
  name: 'Operation Events',
  description: 'Watch completed Compute Engine operations in the connected project.',
  eventSchema: output
})
  .routingMatchers(async ctx => [{ projectId: ctx.config.projectId }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { projectId } = ctx.config;
      const saved = stateSchema.safeParse(ctx.input.state);
      if (ctx.input.state != null && !saved.success)
        throw invalid('Invalid saved Compute Engine polling state.');
      const now = Date.now();
      if (!saved.success || saved.data.projectId !== projectId)
        return { events: [], updatedState: { projectId, since: now } };

      const { since, scan } = saved.data;
      if (scan && scan.until <= since)
        throw invalid('Invalid saved Compute Engine scan window.');
      const until = scan?.until ?? now - SETTLE_MS;
      if (until <= since) return { events: [] };
      // endTime is an RFC3339 string, with a possible non-UTC offset. Filter to a
      // superset of date prefixes, then compare actual instants below.
      const filter =
        `(status = DONE) (endTime >= "${utcDate(since - DAY_MS)}") ` +
        `(endTime < "${utcDate(until + 2 * DAY_MS)}")`;
      const client = new ComputeEngineClient({ projectId, token: ctx.auth.token });
      const tokens = new Set(scan?.tokens);
      const events = new Map<string, z.infer<typeof output>>();
      let next = scan?.tokens.at(-1);
      for (let i = 0; i < PAGES_PER_POLL; i++) {
        const page = pageSchema.safeParse(
          await client.request('list Compute Engine operations', {
            method: 'get',
            path: client.projectPath('aggregated/operations'),
            params: {
              filter,
              maxResults: PAGE_SIZE,
              pageToken: next,
              returnPartialSuccess: true
            }
          })
        );
        if (!page.success || page.data.unreachables?.length || incomplete(page.data.warning))
          throw invalid('Compute Engine returned an invalid or incomplete operations page.');
        for (const [scope, list] of Object.entries(page.data.items ?? {})) {
          if (incomplete(list.warning))
            throw invalid('Compute Engine could not list operations in a project scope.');
          for (const operation of list.operations ?? []) {
            if (operation.status !== 'DONE') continue;
            if (!operation.endTime)
              throw invalid('A completed Compute Engine operation lacks an end time.');
            const completed = Date.parse(operation.endTime);
            if (completed < since || completed >= until) continue;
            const link = opLinkPattern.exec(operation.selfLink);
            if (
              !link ||
              link[1] !== projectId ||
              link[2] !== scope ||
              link[3] !== operation.name
            )
              throw invalid(
                'Compute Engine returned an operation outside the connected project or scope.'
              );
            const payload = {
              projectId,
              scope,
              operationId: operation.id,
              operationName: operation.name,
              operationType: operation.operationType,
              targetLink: operation.targetLink,
              targetId: operation.targetId,
              completedAt: operation.endTime,
              status:
                operation.error?.errors?.length || (operation.httpErrorStatusCode ?? 0) >= 400
                  ? ('failed' as const)
                  : ('succeeded' as const),
              errors: operation.error?.errors,
              httpErrorStatusCode: operation.httpErrorStatusCode
            };
            events.set(eventId(payload), payload);
          }
        }
        next = page.data.nextPageToken || undefined;
        if (!next) break;
        assertNewPageToken(tokens, next, () =>
          invalid('Compute Engine repeated an operations page token.')
        );
      }

      return {
        events: [...events].map(([idempotencyKey, payload]) => ({ idempotencyKey, payload })),
        updatedState: next
          ? { projectId, since, scan: { until, tokens: [...tokens].slice(-8) } }
          : { projectId, since: until }
      };
    }
  })
  .build();

export const operationCompleted = SlateTrigger.create(spec, {
  key: 'operation_completed',
  name: 'Operation Completed',
  description: 'A global, regional or zonal Compute Engine operation reached DONE.'
})
  .scopes(computeEngineActionScopes.read)
  .triggerGroup(operationEvents)
  .input(output)
  .output(output)
  .eventAttributes(['projectId', 'scope', 'operationId', 'operationType', 'status'])
  .matches(value => output.safeParse(value).success)
  .map(async ctx => ({
    type: 'operation.completed',
    id: eventId(ctx.input),
    output: ctx.input
  }))
  .build();
