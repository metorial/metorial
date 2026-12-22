import {
  assertNewPageToken,
  createApiServiceError,
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { CodemagicClient } from '../lib/client';
import { spec } from '../spec';

const windowMs = 48 * 60 * 60_000;
const pageLimit = 10;
const id = z.string().regex(/^[A-Za-z0-9_-]+$/);
const teamSelection = z.object({
  teamId: id.describe('Select a Codemagic team or personal account.')
});
const teamPageSchema = z.object({
  data: z.array(z.object({ id, name: z.string() })),
  current_page: z.number().int().positive(),
  total_pages: z.number().int().nonnegative()
});
const time = z.iso.datetime({ offset: true });
const terminal = z.enum(['finished', 'failed', 'canceled', 'timeout', 'skipped']);
const buildPage = z.object({
  cursor: z.string().min(1).nullable(),
  data: z.array(
    z.object({
      id,
      app_id: id,
      workflow: z.object({ id: z.string().min(1), name: z.string().nullish() }),
      status: z.string().min(1),
      created_at: time,
      started_at: time.nullish(),
      finished_at: time.nullish(),
      branch: z.string().nullish(),
      tag: z.string().nullish()
    })
  )
});
const phase = z.enum(['started', 'completed']);
const event = z.object({
  teamId: id,
  buildId: id,
  appId: id,
  workflowId: z.string(),
  workflowName: z.string().nullish(),
  status: z.string(),
  phase,
  occurredAt: time,
  occurredAtSource: z.enum(['provider', 'observed']).optional(),
  branch: z.string().nullish(),
  tag: z.string().nullish()
});
const stateSchema = teamSelection.extend({
  activatedAt: z.number().int().nonnegative(),
  seen: z.array(seenEntrySchema),
  pending: z
    .array(id)
    .max(pageLimit * 100)
    .default([])
});
const keyFor = (value: z.infer<typeof event>) =>
  `${value.teamId}:${value.buildId}:${value.phase}`;

export const buildEvents = triggerGroup(spec, {
  key: 'build_events',
  name: 'Build Events',
  eventSchema: event,
  selectionSchema: teamSelection
})
  .selectionOptions({
    teamId: {
      list: async ctx => {
        const page =
          ctx.input.pageToken === null
            ? 1
            : parseWithServiceError(
                z.number().int().positive(),
                ctx.input.pageToken,
                'Invalid Codemagic team page.'
              );
        const result = parseWithServiceError(
          teamPageSchema,
          await new CodemagicClient(ctx.auth).listTeams(page),
          'Codemagic returned an invalid team page.'
        );
        if (result.current_page !== page)
          throw createApiServiceError('Codemagic returned the wrong team page.');
        const query = ctx.input.query?.toLowerCase();
        return {
          options: result.data
            .filter(
              team => !query || team.id === query || team.name.toLowerCase().includes(query)
            )
            .map(team => ({ value: team.id, label: team.name })),
          nextPageToken: page < result.total_pages ? page + 1 : null
        };
      }
    }
  })
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { teamId } = parseWithServiceError(
        teamSelection,
        ctx.input.selection,
        'Select a Codemagic team.'
      );
      const now = Date.now();
      const client = new CodemagicClient(ctx.auth);
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid Codemagic polling state.'
            );
      if (state && state.teamId !== teamId)
        throw createApiServiceError('The Codemagic polling state belongs to another team.');
      const activatedAt = state?.activatedAt ?? now;
      const cutoff = Math.max(activatedAt, now - windowMs);
      const seen = new Map(state?.seen.map(entry => [entry.key, entry]));
      const previouslyPending = new Set(state?.pending);
      const pending = new Set<string>();
      const events: { payload: z.infer<typeof event>; idempotencyKey: string }[] = [];
      const cursors = new Set<string>();
      let cursor: string | undefined;
      for (let page = 0; page < pageLimit; page++) {
        const result = parseWithServiceError(
          buildPage,
          await client.listTeamBuilds(teamId, cursor),
          'Codemagic returned an invalid build page.'
        );
        for (const build of result.data) {
          const isTerminal = terminal.safeParse(build.status).success;
          if (!isTerminal) pending.add(build.id);
          if (!state) continue;
          const emit = (
            buildPhase: z.infer<typeof phase>,
            occurredAt: string,
            occurredAtSource: 'provider' | 'observed' = 'provider'
          ) => {
            const at = Date.parse(occurredAt);
            if (at <= cutoff || at > now) return;
            const payload = {
              teamId,
              buildId: build.id,
              appId: build.app_id,
              workflowId: build.workflow.id,
              workflowName: build.workflow.name,
              phase: buildPhase,
              occurredAt,
              occurredAtSource,
              status: buildPhase === 'started' ? 'started' : build.status,
              branch: build.branch,
              tag: build.tag
            };
            const idempotencyKey = keyFor(payload);
            const key = seenEntryKey(idempotencyKey);
            if (seen.has(key)) return;
            seen.set(key, { key, at });
            events.push({ payload, idempotencyKey });
          };
          if (build.started_at) emit('started', build.started_at);
          if (isTerminal) {
            if (build.finished_at) emit('completed', build.finished_at);
            else if (previouslyPending.has(build.id) || Date.parse(build.created_at) > cutoff)
              emit('completed', new Date(now).toISOString(), 'observed');
          }
        }
        if (result.cursor === null) break;
        assertNewPageToken(cursors, result.cursor, () =>
          createApiServiceError('Codemagic returned a repeated build page cursor.')
        );
        cursor = result.cursor;
        if (page === pageLimit - 1)
          ctx.warn({
            reason: 'codemagic_build_scan_limit',
            message: 'Only the first ten Codemagic build pages were checked.'
          });
      }
      return {
        events,
        updatedState: {
          teamId,
          activatedAt,
          pending: [...pending],
          seen: pruneSeenEntries(seen.values(), {
            cutoff,
            maxEntries: 8000,
            onOverflow: dropped =>
              ctx.warn({
                reason: 'codemagic_build_dedup_limit',
                message: `Forgot ${dropped} older build event IDs.`
              })
          })
        }
      };
    }
  })
  .routingMatchers(async ctx => {
    const user = parseWithServiceError(
      z.object({ id }),
      await new CodemagicClient(ctx.auth).getCurrentUser(),
      'Codemagic did not return the authenticated user.'
    );
    return [{ userId: user.id }];
  })
  .build();

const lifecycle = (value: z.infer<typeof phase>, key: string, name: string) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(buildEvents)
    .input(event)
    .output(event)
    .eventAttributes(['teamId', 'buildId', 'appId', 'workflowId', 'status', 'branch'])
    .matches(payload => {
      const parsed = event.safeParse(payload);
      return parsed.success && parsed.data.phase === value;
    })
    .map(async ctx => ({ type: `build.${value}`, id: keyFor(ctx.input), output: ctx.input }))
    .build();

export const buildStarted = lifecycle('started', 'build_started', 'Build Started');
export const buildCompleted = lifecycle('completed', 'build_completed', 'Build Completed');
