import {
  buildApiServiceError,
  createApiServiceError,
  parseWithServiceError,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const guid = z.guid().transform(value => value.toLowerCase());
const date = z.iso.datetime({ offset: true });
const selectionSchema = z.object({
  repositoryId: guid
    .meta({ title: 'Repository' })
    .describe('Repository to watch in the configured project.')
});
const configSchema = z.object({
  organization: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9-]*$/i)
    .transform(value => value.toLowerCase()),
  project: z.string().trim().min(1).max(256)
});
const DAY = 24 * 60 * 60 * 1000;
const INDEXING_DELAY = 5 * 60 * 1000;
const PAGE_SIZE = 100;
const PAGE_BUDGET = 5;
const stateSchema = z.object({
  organization: z.string(),
  projectId: guid,
  repositoryId: guid,
  from: z.number().int().min(1).max(8_640_000_000_000_000),
  windowMs: z.number().int().min(1).max(DAY)
});
const repositorySchema = z.object({
  id: guid,
  name: z.string(),
  project: z.object({ id: guid, name: z.string() }),
  isDisabled: z.boolean().optional()
});
const refUpdate = z.object({
  name: z.string(),
  oldObjectId: z.string(),
  newObjectId: z.string()
});
const pusher = z.object({ id: z.string(), displayName: z.string().optional() });
const pushPage = z
  .array(
    z.object({
      pushId: z.number().int().positive(),
      repository: z.object({ id: guid }).optional(),
      date,
      url: z.string(),
      pushedBy: pusher.optional(),
      refUpdates: z.array(refUpdate)
    })
  )
  .max(PAGE_SIZE);

export const pushEventSchema = z.object({
  organization: z.string(),
  projectId: guid,
  projectName: z.string(),
  repositoryId: guid,
  repositoryName: z.string(),
  pushId: z.number().int().positive(),
  pushedAt: date,
  pushedBy: pusher.optional(),
  refNames: z.array(z.string()),
  refUpdates: z.array(refUpdate),
  apiUrl: z.string()
});

export const pushEventId = (event: z.infer<typeof pushEventSchema>) =>
  `${event.repositoryId}:${event.pushId}`;

const parseConfig = (config: unknown) =>
  parseWithServiceError(
    configSchema,
    config,
    'Configure a valid Azure DevOps organization and project.'
  );

const request = async <T>(promise: Promise<T>, operation: string): Promise<T> =>
  promise.catch(error => {
    throw buildApiServiceError(error, {
      providerLabel: 'Azure Repos',
      operation,
      reason: 'azure_repos_push_poll_failed'
    });
  });

export const pushEvents = triggerGroup(spec, {
  key: 'push_events',
  name: 'Repository Push Events',
  description: 'Watch pushes to a selected Azure Repos Git repository.',
  selectionSchema,
  eventSchema: pushEventSchema
})
  .selectionOptions({
    repositoryId: {
      list: async ctx => {
        let config = parseConfig(ctx.config);
        let client = new Client({ token: ctx.auth.token, ...config });
        let offset =
          ctx.input.pageToken == null
            ? 0
            : parseWithServiceError(
                z.number().int().positive(),
                ctx.input.pageToken,
                'Invalid repository page token.'
              );
        let repositories = parseWithServiceError(
          z.array(repositorySchema),
          await request(client.listRepositories(), 'list repositories'),
          'Azure Repos returned an invalid repository list.'
        );
        let query = ctx.input.query?.trim().toLowerCase();
        let matching = repositories
          .filter(
            repo => !repo.isDisabled && (!query || repo.name.toLowerCase().includes(query))
          )
          .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
        return {
          options: matching
            .slice(offset, offset + PAGE_SIZE)
            .map(repo => ({ value: repo.id, label: repo.name })),
          nextPageToken: offset + PAGE_SIZE < matching.length ? offset + PAGE_SIZE : null
        };
      }
    }
  })
  .routingMatchers(async ctx => {
    let { organization, project } = parseConfig(ctx.config);
    // Polling runs with the selected repository and the connection's credentials.
    return [{ organization, project: project.toLowerCase() }];
  })
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let config = parseConfig(ctx.config);
      let { repositoryId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select an Azure Repos Git repository to watch.'
      );
      let client = new Client({ token: ctx.auth.token, ...config });
      let repo = parseWithServiceError(
        repositorySchema,
        await request(client.getRepository(repositoryId), 'get repository'),
        'Azure Repos returned an invalid repository.'
      );
      let project = config.project.toLowerCase();
      if (
        repo.id !== repositoryId ||
        repo.isDisabled ||
        (repo.project.id !== project && repo.project.name.toLowerCase() !== project)
      ) {
        throw createApiServiceError(
          'The selected Git repository is not active in the configured project.'
        );
      }

      let scope = {
        organization: config.organization,
        projectId: repo.project.id,
        repositoryId
      };
      let state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid saved Azure Repos push checkpoint.'
            );
      if (
        !state ||
        state.organization !== scope.organization ||
        state.projectId !== scope.projectId ||
        state.repositoryId !== scope.repositoryId
      ) {
        return { events: [], updatedState: { ...scope, from: Date.now(), windowMs: DAY } };
      }

      let to = Math.min(Date.now() - INDEXING_DELAY, state.from + state.windowMs);
      if (to <= state.from) return { events: [] };
      let collected = new Map<
        number,
        { payload: z.infer<typeof pushEventSchema>; idempotencyKey: string }
      >();

      for (let page = 0; page < PAGE_BUDGET; page++) {
        let pushes = parseWithServiceError(
          pushPage,
          await request(
            client.listPushes(repositoryId, {
              top: PAGE_SIZE,
              skip: page * PAGE_SIZE,
              // Query just outside the half-open window; provider timestamps can have sub-ms precision.
              fromDate: new Date(state.from - 1).toISOString(),
              toDate: new Date(to).toISOString(),
              includeRefUpdates: true
            }),
            'list Git pushes'
          ),
          'Azure Repos returned invalid Git pushes.'
        );
        for (let push of pushes) {
          if (push.repository && push.repository.id !== repositoryId) {
            throw createApiServiceError(
              'Azure Repos returned a push from a different repository.'
            );
          }
          let timestamp = Date.parse(push.date);
          if (timestamp < state.from || timestamp >= to) continue;
          if (collected.has(push.pushId)) {
            throw createApiServiceError(
              'Azure Repos returned overlapping pages for the Git push window.'
            );
          }
          let payload = {
            ...scope,
            projectName: repo.project.name,
            repositoryName: repo.name,
            pushId: push.pushId,
            pushedAt: push.date,
            pushedBy: push.pushedBy,
            refNames: push.refUpdates.map(ref => ref.name),
            refUpdates: push.refUpdates,
            apiUrl: push.url
          };
          collected.set(push.pushId, { payload, idempotencyKey: pushEventId(payload) });
        }

        if (pushes.length < PAGE_SIZE) {
          return {
            events: [...collected.values()].sort(
              (a, b) =>
                Date.parse(a.payload.pushedAt) - Date.parse(b.payload.pushedAt) ||
                a.payload.pushId - b.payload.pushId
            ),
            updatedState: { ...scope, from: to, windowMs: Math.min(DAY, state.windowMs * 2) }
          };
        }
      }

      let span = to - state.from;
      if (span <= 1)
        throw createApiServiceError(
          'Too many Azure Repos pushes in one millisecond to safely advance the checkpoint.'
        );
      ctx.warn({
        reason: 'azure_repos_push_poll_page_budget',
        message: 'Git push discovery will retry a shorter time window.'
      });
      return { events: [], updatedState: { ...state, windowMs: Math.floor(span / 2) } };
    }
  })
  .build();
