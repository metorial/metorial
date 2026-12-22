import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client, resolveDataPlaneUrl } from '../lib/client';
import { spec } from '../spec';

const resourceId = z.string().regex(/^[A-Za-z0-9_-]{1,256}$/);
const projectSelection = z.object({
  projectId: resourceId.describe(
    'Project ID shown on the Data Plane tab in the HoneyHive project API key settings.'
  )
});
const identity = (serverUrl: string) => ({ serverUrl: resolveDataPlaneUrl(serverUrl) });
const watch = projectSelection.extend({ serverUrl: z.string() });
const ts = z.iso.datetime({ offset: true });
const ms = z.number().nonnegative().max(8.64e15);
const seenEntry = z.tuple([resourceId, ms]);
const sessionState = watch
  .extend({
    activatedAt: ms,
    through: ms,
    seen: z.array(seenEntry).max(1000)
  })
  .refine(value => value.through >= value.activatedAt);
const sessionPage = z.object({
  events: z.array(z.object({ event_type: z.string() }).passthrough()).max(100),
  count: z.number().int().nonnegative()
});
const sessionRow = z.object({
  project_id: resourceId.nullish(),
  event_id: resourceId,
  session_id: resourceId,
  event_name: z.string().nullish(),
  source: z.string().nullish(),
  start_time: ms
});
const sessionOutput = projectSelection.extend({
  eventId: resourceId,
  sessionId: resourceId,
  name: z.string().nullable(),
  source: z.string().nullable(),
  startedAt: ts
});
const overlap = 10 * 60_000;

export const traceSessions = triggerGroup(spec, {
  key: 'trace_sessions',
  name: 'HoneyHive Trace Sessions',
  description: 'Watch new trace sessions in the selected project.',
  selectionSchema: projectSelection,
  eventSchema: sessionOutput
})
  // Poll results are delivered to the same credential and project selection that fetched them.
  .routingMatchers(async ({ config }) => [identity(config.serverUrl)])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ({ auth, config, input }) => {
      const { projectId } = parseWithServiceError(
        projectSelection,
        input.selection,
        'Select a HoneyHive project.'
      );
      const scope = { projectId, ...identity(config.serverUrl) };
      const now = Date.now();
      if (input.state == null)
        return {
          events: [],
          updatedState: { ...scope, activatedAt: now, through: now, seen: [] }
        };
      const saved = parseWithServiceError(
        sessionState,
        input.state,
        'The saved HoneyHive trace checkpoint is invalid.'
      );
      if (saved.projectId !== projectId || saved.serverUrl !== scope.serverUrl)
        throw createApiServiceError('The selected HoneyHive project or server has changed.');
      if (now <= saved.through) return { events: [] };
      const from = Math.max(saved.activatedAt, saved.through - overlap);
      let end = now;
      const seen = new Map(saved.seen);
      const events: { payload: z.infer<typeof sessionOutput>; idempotencyKey: string }[] = [];
      const client = new Client({ token: auth.token, ...scope });
      for (let page = 1; page <= 10; page++) {
        const data = parseWithServiceError(
          sessionPage,
          await client.searchProjectSessions(
            projectId,
            page,
            new Date(from).toISOString(),
            new Date(end).toISOString()
          ),
          'HoneyHive returned an invalid sessions page.'
        );
        // A busy window is narrowed so the checkpoint can still advance.
        if (page === 1 && data.count > 1000 && end - saved.through > 1000) {
          end = saved.through + Math.floor((end - saved.through) / 2);
          page = 0;
          continue;
        }
        for (const raw of data.events) {
          if (raw.event_type !== 'session') continue;
          const item = parseWithServiceError(
            sessionRow,
            raw,
            'HoneyHive returned an invalid session.'
          );
          if (item.project_id && item.project_id !== projectId)
            throw createApiServiceError(
              'HoneyHive returned a session for a different project.'
            );
          if (
            item.start_time < from ||
            item.start_time <= saved.activatedAt ||
            item.start_time > end ||
            seen.has(item.event_id)
          )
            continue;
          seen.set(item.event_id, item.start_time);
          events.push({
            idempotencyKey: item.event_id,
            payload: {
              projectId,
              eventId: item.event_id,
              sessionId: item.session_id,
              name: item.event_name ?? null,
              source: item.source ?? null,
              startedAt: new Date(item.start_time).toISOString()
            }
          });
        }
        if (page * 100 >= data.count) {
          return {
            events,
            updatedState: parseWithServiceError(
              sessionState,
              {
                ...saved,
                through: end,
                seen: [...seen].filter(([, when]) => when >= end - overlap)
              },
              'The HoneyHive trace watch exceeded its checkpoint limit.'
            )
          };
        }
      }
      throw createApiServiceError(
        'The HoneyHive trace watch exceeded its ten-page scan limit.'
      );
    }
  })
  .build();

export const sessionStarted = SlateTrigger.create(spec, {
  key: 'session_started',
  name: 'Trace Session Started'
})
  .triggerGroup(traceSessions)
  .input(sessionOutput)
  .output(sessionOutput)
  .eventAttributes(['projectId', 'sessionId', 'source'])
  .matches(payload => sessionOutput.safeParse(payload).success)
  .map(async ({ input }) => ({ id: input.eventId, type: 'session.started', output: input }))
  .build();
