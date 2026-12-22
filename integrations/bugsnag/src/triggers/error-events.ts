import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { apiEndpoints, BugsnagClient } from '../lib/client';
import { spec } from '../spec';

const id = z
  .string()
  .regex(/^[A-Za-z0-9_-]+$/)
  .max(128);
const selection = z.object({
  projectId: id.describe(
    'BugSnag project ID. Use list_projects to find projects you can access.'
  )
});
const epochMillis = z
  .number()
  .int()
  .min(0)
  .max(8_640_000_000_000_000 - 1);
const checkpoint = selection.extend({
  endpoint: z.enum(apiEndpoints),
  after: epochMillis,
  pending: z.object({ through: epochMillis, next: z.url() }).optional()
});
const time = z.iso.datetime({ offset: true });
const rows = z.array(
  z.object({
    id,
    error_id: id.nullish(),
    received_at: time,
    error_class: z.string().nullish(),
    message: z.string().nullish(),
    severity: z.string().nullish(),
    unhandled: z.boolean().nullish(),
    app: z.object({ releaseStage: z.string().nullish() }).nullish(),
    exceptions: z
      .array(z.object({ errorClass: z.string().nullish(), message: z.string().nullish() }))
      .nullish()
  })
);
const output = z.object({
  eventId: id,
  errorId: id.nullable(),
  projectId: id,
  receivedAt: time,
  exceptionClass: z.string().nullable(),
  message: z.string().nullable(),
  severity: z.string().nullable(),
  releaseStage: z.string().nullable(),
  unhandled: z.boolean().nullable()
});
const event = output.extend({ kind: z.literal('error.occurred') });
const pageBudget = 4;
const eventId = (endpoint: string, value: z.infer<typeof output>) =>
  `${new URL(endpoint).hostname}:${value.projectId}:${value.eventId}`;
const pollError = (message: string) =>
  createApiServiceError(message, { reason: 'bugsnag_event_poll_invalid' });

// https://developer.smartbear.com/bugsnag/docs/data-access
// https://api.swaggerhub.com/apis/smartbear-public/bugsnag-data-access-api/2
export const errorEvents = triggerGroup(spec, {
  key: 'error_events',
  name: 'Error Events',
  description: 'Watch a BugSnag project for new individual error events.',
  selectionSchema: selection,
  eventSchema: event
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { projectId } = parseWithServiceError(
        selection,
        ctx.input.selection,
        'Select a BugSnag project.'
      );
      const endpoint = ctx.auth.apiEndpoint ?? apiEndpoints[0];
      const client = new BugsnagClient(ctx.auth);
      if (ctx.input.state == null) {
        const after = Date.now();
        const project = await client.getProject(projectId);
        if (project?.id !== projectId)
          throw pollError('BugSnag returned a different project.');
        return { events: [], updatedState: { projectId, endpoint, after } };
      }
      const saved = parseWithServiceError(
        checkpoint,
        ctx.input.state,
        'Invalid BugSnag event checkpoint.'
      );
      if (saved.projectId !== projectId || saved.endpoint !== endpoint)
        throw pollError('The BugSnag checkpoint belongs to a different project or endpoint.');
      const { after } = saved;
      const through =
        saved.pending?.through ?? Math.min(Date.now() - 120_000, after + 3600_000);
      if (saved.pending && through <= after) throw pollError('Invalid BugSnag event window.');
      if (through <= after) return { events: [] };
      let next = saved.pending?.next;
      const visited = new Set<string>();
      const events = new Map<
        string,
        { payload: z.infer<typeof event>; idempotencyKey: string }
      >();
      for (let page = 0; page < pageBudget; page++) {
        if (next !== undefined) visited.add(next);
        const result = await client.listEvents(projectId, {
          perPage: 100,
          sort: 'timestamp',
          direction: 'asc',
          pageUrl: next,
          filters: {
            'event.since': [{ type: 'eq', value: new Date(after - 1).toISOString() }],
            'event.before': [{ type: 'eq', value: new Date(through + 1).toISOString() }]
          }
        });
        for (const row of parseWithServiceError(
          rows,
          result,
          'BugSnag returned an invalid event list.'
        )) {
          const received = Date.parse(row.received_at);
          if (received < after || received >= through) continue;
          const payload = {
            kind: 'error.occurred' as const,
            eventId: row.id,
            projectId,
            errorId: row.error_id ?? null,
            receivedAt: row.received_at,
            exceptionClass: row.error_class ?? row.exceptions?.[0]?.errorClass ?? null,
            message: row.message ?? row.exceptions?.[0]?.message ?? null,
            severity: row.severity ?? null,
            releaseStage: row.app?.releaseStage ?? null,
            unhandled: row.unhandled ?? null
          };
          events.set(row.id, { payload, idempotencyKey: eventId(endpoint, payload) });
        }
        next = client.pageInfo.nextPageUrl;
        if (next === undefined)
          return {
            events: [...events.values()],
            updatedState: { projectId, endpoint, after: through }
          };
        if (visited.has(next)) throw pollError('BugSnag repeated the event page cursor.');
      }
      return {
        events: [...events.values()],
        updatedState: { projectId, endpoint, after, pending: { through, next } }
      };
    }
  })
  .routingMatchers(async ctx => {
    const client = new BugsnagClient(ctx.auth);
    const orgs = await client.listOrganizations({ perPage: 100 });
    const endpoint = ctx.auth.apiEndpoint ?? apiEndpoints[0];
    return orgs.map(org => ({ endpoint, organizationId: org.id }));
  })
  .build();

export const errorOccurred = SlateTrigger.create(spec, {
  key: 'error_occurred',
  name: 'Error Occurred',
  description: 'Runs when BugSnag records a new error occurrence in the selected project.'
})
  .triggerGroup(errorEvents)
  .input(event)
  .output(output)
  .eventAttributes(['projectId', 'errorId', 'severity', 'releaseStage'])
  .matches(value => event.safeParse(value).success)
  .map(async ({ auth, input: { kind, ...rest } }) => ({
    type: kind,
    id: eventId(auth.apiEndpoint ?? apiEndpoints[0], rest),
    output: rest
  }))
  .build();
