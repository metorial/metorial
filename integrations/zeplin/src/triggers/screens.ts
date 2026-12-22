import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { ZeplinClient } from '../lib/client';
import { spec } from '../spec';

const pageSize = 100;
// Pages overlap so that screens shifting during the scan are not skipped.
const pageStep = 90;
const pageLimit = 112;
const zeplinId = z.string().regex(/^[a-f0-9]{24}$/i);
const project = z.object({ id: zeplinId, name: z.string() });
const user = z.object({ id: zeplinId });
const screen = z.object({
  id: zeplinId,
  name: z.string(),
  number_of_versions: z.int().nonnegative(),
  created: z.int().nonnegative(),
  updated: z.int().nonnegative().nullish()
});
const selectionSchema = z.object({
  projectId: zeplinId.describe('The active Zeplin project to watch.')
});
const eventSchema = z.object({
  projectId: zeplinId,
  screenId: zeplinId,
  name: z.string(),
  createdAt: z.int().nonnegative(),
  updatedAt: z.int().nonnegative(),
  versionCount: z.int().nonnegative()
});
const revisionSchema = z.string().regex(/^\d+:\d+$/);
const stateSchema = selectionSchema.extend({
  userId: zeplinId,
  revisions: z.record(zeplinId, revisionSchema)
});
const revision = (row: z.infer<typeof eventSchema>) => `${row.updatedAt}:${row.versionCount}`;
const eventId = (row: z.infer<typeof eventSchema>) =>
  `${row.projectId}:${row.screenId}:${revision(row)}`;
const getUserId = async (client: ZeplinClient) =>
  parseWithServiceError(
    user,
    await client.getCurrentUser(),
    'Zeplin returned an invalid user.'
  ).id;

export const screenChanges = triggerGroup(spec, {
  key: 'screen_changes',
  name: 'Screen Changes',
  description: 'Watch screens in an active Zeplin project.',
  eventSchema,
  selectionSchema
})
  .selectionOptions({
    projectId: {
      list: async ctx => {
        const token: unknown = ctx.input.pageToken;
        const offset =
          token === null ? 0 : typeof token === 'string' ? Number(token) : Number.NaN;
        if (
          (typeof token === 'string' && !/^[1-9]\d*$/.test(token)) ||
          !Number.isSafeInteger(offset) ||
          offset % pageSize !== 0 ||
          offset > Number.MAX_SAFE_INTEGER - pageSize
        )
          throw createApiServiceError('Invalid Zeplin project page token.');
        const rows = parseWithServiceError(
          z.array(project).max(pageSize),
          await new ZeplinClient(ctx.auth.token).listProjects({
            status: 'active',
            limit: pageSize,
            offset
          }),
          'Zeplin returned invalid projects.'
        );
        const query = ctx.input.query?.toLowerCase();
        return {
          options: rows
            .filter(row => !query || `${row.name} ${row.id}`.toLowerCase().includes(query))
            .map(row => ({ value: row.id, label: row.name })),
          nextPageToken: rows.length < pageSize ? null : String(offset + pageSize)
        };
      }
    }
  })
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { projectId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select an active Zeplin project.'
      );
      const client = new ZeplinClient(ctx.auth.token);
      const userId = await getUserId(client);
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(stateSchema, ctx.input.state, 'Invalid Zeplin poll state.');
      if (state && (state.projectId !== projectId || state.userId !== userId))
        throw createApiServiceError(
          'The Zeplin checkpoint belongs to a different project or user.'
        );

      const revisions = new Map<string, string>();
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      for (let page = 0; page < pageLimit; page++) {
        const rows = parseWithServiceError(
          z.array(screen).max(pageSize),
          await client.listScreens(projectId, { limit: pageSize, offset: page * pageStep }),
          'Zeplin returned invalid project screens.'
        );
        for (const row of rows) {
          if (revisions.has(row.id)) continue;
          const payload = {
            projectId,
            screenId: row.id,
            name: row.name,
            createdAt: row.created,
            updatedAt: row.updated ?? row.created,
            versionCount: row.number_of_versions
          };
          const currentRevision = revision(payload);
          revisions.set(row.id, currentRevision);
          if (state && state.revisions[row.id] !== currentRevision)
            events.push({ payload, idempotencyKey: eventId(payload) });
        }
        if (rows.length < pageSize) break;
        if (page === pageLimit - 1)
          ctx.warn({
            message: 'Zeplin project is very large; only about 10,000 screens are watched.',
            projectId
          });
      }
      return {
        events,
        updatedState: { projectId, userId, revisions: Object.fromEntries(revisions) }
      };
    }
  })
  .routingMatchers(async ctx => [
    { userId: await getUserId(new ZeplinClient(ctx.auth.token)) }
  ])
  .build();

export const screenChanged = SlateTrigger.create(spec, {
  key: 'screen_changed',
  name: 'Screen Changed',
  description: 'A new or revised screen was observed in the selected Zeplin project.'
})
  .triggerGroup(screenChanges)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['projectId', 'screenId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'screen.changed', id: eventId(input), output: input }))
  .build();
