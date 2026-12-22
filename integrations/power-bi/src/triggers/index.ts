import {
  buildApiServiceError,
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { PowerBIClient } from '../lib/client';
import { spec } from '../spec';

const HISTORY_LIMIT = 60;
const OVERLAP_MS = 60 * 60 * 1000;
const timestamp = z.iso.datetime({ offset: true });
const selectionSchema = z.object({
  workspaceId: z
    .guid()
    .optional()
    .describe('Workspace ID from List Workspaces. Leave empty for My workspace.'),
  datasetId: z.guid().describe('Semantic model ID from List Datasets in the chosen workspace.')
});
const statusSchema = z.enum(['Completed', 'Failed']);
const outputSchema = z.object({
  workspaceId: z.guid().nullable(),
  datasetId: z.guid(),
  requestId: z.string().min(1),
  status: statusSchema,
  refreshType: z.string().optional(),
  startTime: timestamp,
  endTime: timestamp,
  serviceExceptionJson: z.string().optional()
});
const eventSchema = outputSchema.extend({ source: z.literal('refresh_history') });
type RefreshEvent = z.infer<typeof eventSchema>;
const eventId = (event: RefreshEvent) =>
  `${event.workspaceId ?? 'my-workspace'}:${event.datasetId}:${event.requestId}`;
const stateSchema = z.object({
  target: z.string().min(1),
  checkpoint: z.number().int().nonnegative(),
  seen: z.array(seenEntrySchema).max(HISTORY_LIMIT * 2)
});

export const datasetRefreshEvents = triggerGroup(spec, {
  key: 'dataset_refresh_events',
  name: 'Semantic Model Refresh History',
  description:
    'Checks one Power BI semantic model for successful or failed refreshes every 15 minutes.',
  selectionSchema,
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { workspaceId, datasetId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a Power BI semantic model and, if needed, its workspace.',
        { reason: 'power_bi_refresh_selection_invalid' }
      );
      const target = `${workspaceId ?? 'my-workspace'}:${datasetId}`;
      const now = Date.now();
      const saved = stateSchema.safeParse(ctx.input.state);
      if (ctx.input.state != null && !saved.success) {
        ctx.warn({
          reason: 'power_bi_refresh_state_invalid',
          message: 'Recording a new refresh history baseline.'
        });
      }
      const previous = saved.success && saved.data.target === target ? saved.data : undefined;
      const from = Math.min(previous?.checkpoint ?? now, now) - OVERLAP_MS;
      const cutoff = now - OVERLAP_MS;
      const reported = new Map((previous?.seen ?? []).map(({ key, at }) => [key, at]));
      let history: unknown[];
      try {
        history = await new PowerBIClient({ token: ctx.auth.token }).getRefreshHistory(
          datasetId,
          workspaceId,
          HISTORY_LIMIT
        );
      } catch (error) {
        throw buildApiServiceError(error, {
          providerLabel: 'Power BI',
          operation: 'read semantic model refresh history',
          reason: 'power_bi_refresh_poll_failed'
        });
      }

      const events: { payload: RefreshEvent; idempotencyKey: string }[] = [];
      let invalidRows = 0;
      for (const row of history) {
        const status = z.object({ status: z.string() }).safeParse(row);
        if (status.success && !statusSchema.safeParse(status.data.status).success) continue;
        const event = eventSchema.safeParse({
          ...(typeof row === 'object' && row !== null ? row : {}),
          workspaceId: workspaceId ?? null,
          datasetId,
          source: 'refresh_history'
        });
        if (!event.success) {
          invalidRows += 1;
          continue;
        }
        const at = Date.parse(event.data.endTime);
        if (at < from || at > now) continue;
        const idempotencyKey = eventId(event.data);
        const key = seenEntryKey(idempotencyKey);
        if (reported.has(key)) continue;
        reported.set(key, at);
        // The first check only records what is already in the history.
        if (previous) events.push({ payload: event.data, idempotencyKey });
      }
      if (invalidRows) {
        ctx.warn({
          reason: 'power_bi_refresh_rows_invalid',
          message: `Skipped ${invalidRows} refresh history entries with missing or invalid fields.`
        });
      }
      const seen = pruneSeenEntries(
        Array.from(reported, ([key, at]) => ({ key, at })),
        { cutoff, maxEntries: HISTORY_LIMIT * 2 }
      );
      return { events, updatedState: { target, checkpoint: now, seen } };
    }
  })
  // Polls use only the selected model and the requesting connection's OAuth token.
  // Power BI does not expose a connection identity to match via these endpoints.
  .routingMatchers(async () => [])
  .build();

const refreshTrigger = (
  key: string,
  name: string,
  status: z.infer<typeof statusSchema>,
  type: string
) =>
  SlateTrigger.create(spec, {
    key,
    name,
    description: `${name} for the selected Power BI semantic model.`
  })
    .triggerGroup(datasetRefreshEvents)
    .input(eventSchema.extend({ status: z.literal(status) }))
    .output(outputSchema)
    .eventAttributes(['workspaceId', 'datasetId', 'requestId', 'status'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return event.success && event.data.status === status;
    })
    .map(async ctx => {
      const { source: _, ...output } = ctx.input;
      return { type, id: eventId(ctx.input), output };
    })
    .build();

export const datasetRefreshCompleted = refreshTrigger(
  'dataset_refresh_completed',
  'Semantic Model Refresh Completed',
  'Completed',
  'dataset.refresh.completed'
);
export const datasetRefreshFailed = refreshTrigger(
  'dataset_refresh_failed',
  'Semantic Model Refresh Failed',
  'Failed',
  'dataset.refresh.failed'
);
