import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { HoneybadgerClient } from '../lib/client';
import { spec } from '../spec';

const id = z.number().int().positive();
const region = z.enum(['us', 'eu']);
const selection = z.object({
  projectId: id.describe(
    'Honeybadger project to monitor. Use list_projects to find projects you can access.'
  )
});
const seconds = z.number().int().nonnegative();
const checkpoint = selection.extend({
  region,
  after: seconds,
  pending: z.object({ through: seconds, nextUrl: z.url() }).optional()
});
const time = z.iso.datetime({ offset: true });
const rows = z.array(
  z.object({
    id,
    project_id: id,
    klass: z.string().nullish(),
    message: z.string().nullish(),
    environment: z.string().nullish(),
    created_at: time,
    url: z.url().nullish()
  })
);
const output = z.object({
  projectId: id,
  faultId: id,
  exceptionClass: z.string().nullable(),
  message: z.string().nullable(),
  environment: z.string().nullable(),
  createdAt: time,
  url: z.url().nullable()
});
const event = output.extend({ kind: z.literal('error.created'), region });
const eventId = (value: z.infer<typeof event>) =>
  `${value.region}:${value.projectId}:fault:${value.faultId}`;
const pollError = (message: string) =>
  createApiServiceError(message, { reason: 'honeybadger_fault_poll_invalid' });
const pageBudget = 6;

// https://docs.honeybadger.io/api/getting-started/
// https://docs.honeybadger.io/api/faults/#get-a-fault-list-or-fault-details
export const projectEvents = triggerGroup(spec, {
  key: 'project_events',
  name: 'Project Events',
  description: 'Watch a Honeybadger project for newly created errors.',
  selectionSchema: selection,
  eventSchema: event
})
  .selectionOptions({
    projectId: {
      list: async ctx => {
        const pageToken =
          ctx.input.pageToken == null
            ? undefined
            : parseWithServiceError(
                z.url(),
                ctx.input.pageToken,
                'Invalid Honeybadger project page token.'
              );
        const query = ctx.input.query?.trim().toLowerCase();
        const result = await new HoneybadgerClient(ctx.auth).listProjects({
          nextUrl: pageToken
        });
        const projects = new Map(
          result.results
            .filter(project => project.active !== false && id.safeParse(project.id).success)
            .map(project => [project.id, project] as const)
        );
        return {
          options: [...projects.values()]
            .filter(project => !query || project.name.toLowerCase().includes(query))
            .map(project => ({ value: project.id, label: project.name })),
          nextPageToken: result.links?.next ?? null
        };
      }
    }
  })
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { projectId } = parseWithServiceError(
        selection,
        ctx.input.selection,
        'Select a Honeybadger project.'
      );
      const deployment = ctx.auth.region ?? 'us';
      const client = new HoneybadgerClient(ctx.auth);
      const now = Math.floor(Date.now() / 1000);
      if (ctx.input.state == null) {
        const project = await client.getProject(String(projectId));
        if (project.id !== projectId || project.active === false)
          throw pollError('The selected Honeybadger project is unavailable.');
        return { events: [], updatedState: { projectId, region: deployment, after: now } };
      }
      const saved = parseWithServiceError(
        checkpoint,
        ctx.input.state,
        'Invalid Honeybadger event checkpoint.'
      );
      if (saved.projectId !== projectId || saved.region !== deployment)
        throw pollError(
          'The Honeybadger checkpoint belongs to a different project or region.'
        );
      const { after } = saved;
      const through = saved.pending?.through ?? Math.min(now - 120, after + 3600);
      if (saved.pending && through <= after)
        throw pollError('Invalid Honeybadger event window.');
      if (through <= after) return { events: [] };
      let nextUrl = saved.pending?.nextUrl;
      const seen = new Set<string>();
      const events = new Map<
        number,
        { payload: z.infer<typeof event>; idempotencyKey: string }
      >();
      for (let page = 0; page < pageBudget; page++) {
        if (nextUrl !== undefined) seen.add(nextUrl);
        const response = await client.listFaults(String(projectId), {
          createdAfter: Math.max(0, after - 1),
          nextUrl,
          limit: 25
        });
        for (const row of parseWithServiceError(
          rows,
          response.results,
          'Honeybadger returned an invalid fault list.'
        )) {
          if (row.project_id !== projectId)
            throw pollError('Honeybadger returned an error from a different project.');
          const created = Date.parse(row.created_at);
          if (created < after * 1000 || created >= through * 1000) continue;
          const payload = {
            kind: 'error.created' as const,
            region: deployment,
            projectId,
            faultId: row.id,
            exceptionClass: row.klass ?? null,
            message: row.message ?? null,
            createdAt: row.created_at,
            environment: row.environment ?? null,
            url: row.url ?? null
          };
          events.set(row.id, { payload, idempotencyKey: eventId(payload) });
        }
        nextUrl = response.links?.next ?? undefined;
        if (nextUrl === undefined)
          return {
            events: [...events.values()],
            updatedState: { projectId, region: deployment, after: through }
          };
        if (seen.has(nextUrl)) throw pollError('Honeybadger repeated the fault page cursor.');
      }
      return {
        events: [...events.values()],
        updatedState: { projectId, region: deployment, after, pending: { through, nextUrl } }
      };
    }
  })
  .routingMatchers(async ctx => [
    {
      region: ctx.auth.region ?? 'us',
      credentialId: createHash('sha256').update(ctx.auth.token).digest('hex')
    }
  ])
  .build();

export const errorCreated = SlateTrigger.create(spec, {
  key: 'error_created',
  name: 'Error Created',
  description: 'Runs when a new error is created in the selected Honeybadger project.'
})
  .triggerGroup(projectEvents)
  .input(event)
  .output(output)
  .eventAttributes(['projectId', 'faultId', 'environment'])
  .matches(value => event.safeParse(value).success)
  .map(async ({ input }) => {
    const { kind, region: _region, ...summary } = input;
    return { type: kind, id: eventId(input), output: summary };
  })
  .build();
