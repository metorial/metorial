import {
  createApiServiceError,
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { ModeClient } from '../lib/client';
import { spec } from '../spec';

const token = z.string().regex(/^[A-Za-z0-9_-]+$/);
const date = z.iso.datetime({ offset: true });
const terminal = z.enum(['succeeded', 'failed', 'cancelled', 'completed']);
const selectionSchema = z.object({
  reportToken: token.describe('Mode report token. Use List Reports to find it.')
});
const row = z.object({
  token,
  state: z.string().min(1),
  updated_at: date,
  completed_at: z.union([date, z.literal('')]).nullish()
});
const outputSchema = z.object({
  workspace: z.string().min(1),
  reportToken: token,
  runToken: token,
  status: terminal,
  completedAt: date
});
const eventSchema = outputSchema.extend({ eventId: z.string().min(1) });
const pageBudget = 5;
const rowBudget = 500;
const maxSeen = 5000;
const overlap = 60 * 60_000;
const instant = z.number().int().min(0).max(8_640_000_000_000_000);
const cursorSchema = z.string().min(1).max(4096);
const boundarySchema = row.pick({ token: true, updated_at: true });
const scanSchema = z.object({
  until: instant,
  cursor: cursorSchema.nullable(),
  offset: instant,
  boundary: boundarySchema.optional(),
  recentCursors: cursorSchema.array().max(8)
});
const checkpoint = z.object({
  workspace: z.string().min(1),
  reportToken: token,
  activatedAt: instant,
  through: instant,
  scan: scanSchema.optional(),
  seen: z.array(z.tuple([token, instant])).max(maxSeen)
});

// https://mode.com/developer/api-reference/analytics/report-runs/
export const reportRunEvents = triggerGroup(spec, {
  key: 'report_runs',
  name: 'Report Runs',
  description: 'Watch completed runs of a selected Mode report.',
  selectionSchema,
  eventSchema
})
  .routingMatchers(async ctx => [{ workspace: ModeClient.fromContext(ctx).workspaceSlug }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { reportToken } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a Mode report.'
      );
      const client = ModeClient.fromContext(ctx);
      const workspace = client.workspaceSlug;
      const previous =
        ctx.input.state == null
          ? null
          : parseWithServiceError(checkpoint, ctx.input.state, 'Invalid Mode run checkpoint.');
      if (
        previous &&
        (previous.workspace !== workspace || previous.reportToken !== reportToken)
      )
        throw createApiServiceError('The Mode run checkpoint belongs to a different report.');

      const now = Math.max(Date.now(), previous?.through ?? 0);
      const activatedAt = previous?.activatedAt ?? now;
      const through = previous?.through ?? now;
      const cutoff = Math.max(activatedAt, through - overlap);
      // The Mode filter accepts whole-second values. Keep the actual boundary locally.
      const filterDate = new Date(Math.floor((cutoff - 1) / 1000) * 1000)
        .toISOString()
        .replace('.000Z', 'Z');
      const options = {
        filter: `updated_at.gt.${filterDate}`,
        order: 'asc',
        orderBy: 'updated_at'
      } as const;
      if (!previous) {
        await client.readReportRunPage(reportToken, options, null);
        return {
          events: [],
          updatedState: { workspace, reportToken, activatedAt, through, seen: [] }
        };
      }

      let scan: z.infer<typeof scanSchema> | undefined = previous.scan ?? {
        until: now,
        cursor: null,
        offset: 0,
        recentCursors: []
      };
      const until = scan.until;
      const seen = new Map(previous.seen);
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let remaining = rowBudget;
      for (let page = 0; scan && page < pageBudget && remaining > 0; page++) {
        const { rows, next } = await client.readReportRunPage(
          reportToken,
          options,
          scan.cursor
        );
        const end = Math.min(rows.length, scan.offset + remaining);
        const boundary =
          scan.offset > 0 ? boundarySchema.safeParse(rows[scan.offset - 1]) : null;
        if (
          boundary &&
          (!boundary.success ||
            boundary.data.token !== scan.boundary?.token ||
            boundary.data.updated_at !== scan.boundary?.updated_at)
        ) {
          // Restart a changed page with the already emitted run IDs retained.
          ctx.warn('mode_report_run_page_boundary_moved');
          scan = { until, cursor: null, offset: 0, recentCursors: [] };
          break;
        }
        const slice: z.output<typeof row>[] = parseWithServiceError(
          row.array(),
          rows.slice(scan.offset, end),
          'Invalid Mode report runs in the polling window.'
        );
        remaining -= slice.length;
        let pastWindow = false;
        for (const run of slice) {
          // The ascending HAL scan, not a strict timestamp cursor, carries
          // ties across both page and poll boundaries.
          if (Date.parse(run.updated_at) > until) {
            pastWindow = true;
            break;
          }
          const status = terminal.safeParse(run.state);
          if (!status.success || !run.completed_at) continue;
          const completed = Date.parse(run.completed_at);
          if (
            completed <= activatedAt ||
            completed < cutoff ||
            completed > until ||
            seen.has(run.token)
          )
            continue;
          const eventId = JSON.stringify([workspace, reportToken, run.token]);
          seen.set(run.token, completed);
          events.push({
            idempotencyKey: eventId,
            payload: {
              eventId,
              workspace,
              reportToken,
              runToken: run.token,
              status: status.data,
              completedAt: run.completed_at
            }
          });
        }
        if (pastWindow || (end === rows.length && !next)) {
          scan = undefined;
        } else if (end < rows.length) {
          const tail = slice[slice.length - 1];
          if (!tail)
            throw createApiServiceError('Mode report run pagination did not advance.');
          scan = {
            ...scan,
            offset: end,
            boundary: { token: tail.token, updated_at: tail.updated_at }
          };
        } else if (next) {
          const cursor = parseWithServiceError(
            cursorSchema,
            next,
            'Invalid Mode continuation.'
          );
          if (cursor === scan.cursor || scan.recentCursors.includes(cursor))
            throw createApiServiceError('Mode report run pagination repeated a link.');
          scan = {
            until,
            cursor,
            offset: 0,
            recentCursors: [...scan.recentCursors, cursor].slice(-8)
          };
        }
      }
      const completedThrough = scan ? through : until;
      const retained = pruneSeenEntries(
        [...seen].map(([key, at]) => ({ key, at })),
        {
          cutoff: Math.max(activatedAt, completedThrough - overlap),
          maxEntries: maxSeen,
          onOverflow: () => ctx.warn('mode_report_run_dedup_limit')
        }
      );
      return {
        events,
        updatedState: {
          workspace,
          reportToken,
          activatedAt,
          through: completedThrough,
          ...(scan ? { scan } : {}),
          seen: retained.map(({ key, at }) => [key, at])
        }
      };
    }
  })
  .build();

export const reportRunFinished = SlateTrigger.create(spec, {
  key: 'report_run_finished',
  name: 'Report Run Finished',
  description: 'Runs when a Mode report run reaches a recorded final state.'
})
  .triggerGroup(reportRunEvents)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['reportToken', 'runToken', 'status'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ({ input: { eventId, ...output } }) => ({
    type: 'report_run.finished',
    id: eventId,
    output
  }))
  .build();
