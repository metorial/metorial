import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { appId, baseUrl, object, pathId } from '../lib/validation';
import { spec } from '../spec';

const selection = z.object({
  workspaceId: z
    .string()
    .describe(
      'Native workspace ID from Search Applications; use the published ID for production data.'
    ),
  tableId: z.string().describe('Internal Budibase DB table ID from Search Tables.')
});
const date = z.iso.datetime({ offset: true });
const output = selection.extend({ rowId: z.string(), timestamp: date });
const eventSchema = output.extend({
  kind: z.enum(['created', 'changed']),
  eventId: z.string()
});
const checkpoint = selection.extend({
  instance: z.string(),
  through: z.number().int().nonnegative()
});
const fields = [
  ['created', 'createdAt'],
  ['changed', 'updatedAt']
] as const;
const pageLimit = 10;
const pollError = (message: string) =>
  createApiServiceError(message, { reason: 'budibase_row_poll' });
const autoDate = z.object({
  autocolumn: z.literal(true),
  type: z.enum(['auto', 'datetime']),
  subtype: z.enum(['createdAt', 'updatedAt']),
  visible: z.boolean().optional()
});

// https://docs.budibase.com/reference/rowsearch
// https://docs.budibase.com/docs/budibasedb
export const rowEvents = triggerGroup(spec, {
  key: 'row_events',
  name: 'Table Row Events',
  description:
    'Watch row creation and recent edits in a Budibase DB table with timestamp auto columns.',
  selectionSchema: selection,
  eventSchema
})
  .routingMatchers(async ctx => [
    { instance: baseUrl(ctx.auth.baseUrl ?? ctx.config.baseUrl) }
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const selected = parseWithServiceError(
        selection,
        ctx.input.selection,
        'Select a Budibase workspace and table.'
      );
      const workspaceId = appId(selected.workspaceId);
      const tableId = pathId(selected.tableId, 'Table ID');
      const instance = baseUrl(ctx.auth.baseUrl ?? ctx.config.baseUrl);
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'Invalid Budibase row checkpoint.'
            );
      if (
        saved &&
        (saved.instance !== instance ||
          saved.workspaceId !== workspaceId ||
          saved.tableId !== tableId)
      )
        throw pollError(
          'The row checkpoint belongs to a different Budibase instance, workspace, or table.'
        );

      const now = Date.now();
      let through = saved ? now - 120_000 : now;
      if (saved && through <= saved.through) return { events: [] };
      const client = Client.fromContext(ctx, workspaceId);
      const table = object(await client.getTable(tableId));
      if (table.sourceType !== 'internal')
        throw pollError('Select an internal Budibase DB table.');
      const columns = new Map<'createdAt' | 'updatedAt', string>();
      for (const [name, raw] of Object.entries(object(table.schema))) {
        const info = autoDate.safeParse(raw);
        if (!info.success || info.data.visible === false) continue;
        if (columns.has(info.data.subtype))
          throw pollError(
            'The watched table must have exactly one Created At and one Updated At auto column.'
          );
        columns.set(info.data.subtype, name);
      }
      if (columns.size !== fields.length)
        throw pollError(
          'Add Created At and Updated At auto columns to the watched Budibase table, then retry.'
        );
      if (!saved)
        return { events: [], updatedState: { instance, workspaceId, tableId, through } };

      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      for (const [kind, fieldType] of fields) {
        const column = columns.get(fieldType);
        if (!column) throw pollError('The Budibase timestamp auto column is missing.');
        const seen = new Set<string>();
        const bookmarks = new Set<string | number>();
        let bookmark: string | number | undefined;
        let latest = saved.through;
        for (let pageNumber = 0; ; pageNumber++) {
          if (pageNumber === pageLimit) {
            // Too many for one poll: close the window before the last row and resume there.
            if (latest - 1 <= saved.through)
              throw pollError(
                'Over 1,000 Budibase rows share one timestamp window; select a lower-volume table.'
              );
            through = latest - 1;
            break;
          }
          const page = await client.searchRows(tableId, {
            query: {
              range: {
                [column]: {
                  low: new Date(saved.through).toISOString(),
                  high: new Date(through).toISOString()
                }
              }
            },
            paginate: true,
            limit: 100,
            sort: { column, order: 'ascending', type: 'string' },
            bookmark
          });
          if (page.rows.length > 100 || page.hasNextPage === undefined)
            throw pollError('Budibase returned incomplete row pagination.');
          for (const row of page.rows) {
            const rowId = pathId(row._id, 'Row ID');
            const timestamp = parseWithServiceError(
              date,
              row[column],
              'Budibase returned an invalid row timestamp.'
            );
            const at = Date.parse(timestamp);
            if (at < saved.through || at > through || seen.has(rowId))
              throw pollError(
                'Budibase returned a duplicate or out-of-window row; the watch will retry.'
              );
            seen.add(rowId);
            latest = at;
            if (at === saved.through) continue;
            const eventId = JSON.stringify([
              workspaceId,
              tableId,
              kind,
              rowId,
              new Date(at).toISOString()
            ]);
            events.push({
              idempotencyKey: eventId,
              payload: { workspaceId, tableId, kind, rowId, timestamp, eventId }
            });
          }
          if (!page.hasNextPage) break;
          if (page.bookmark === undefined || bookmarks.has(page.bookmark))
            throw pollError('Budibase did not advance its row bookmark.');
          bookmarks.add(page.bookmark);
          bookmark = page.bookmark;
        }
      }
      return {
        events: events.filter(({ payload }) => Date.parse(payload.timestamp) <= through),
        updatedState: { instance, workspaceId, tableId, through }
      };
    }
  })
  .build();

const trigger = (kind: 'created' | 'changed', name: string) => {
  const input = eventSchema.extend({ kind: z.literal(kind) });
  return SlateTrigger.create(spec, { key: `row_${kind}`, name })
    .triggerGroup(rowEvents)
    .input(input)
    .output(output)
    .eventAttributes(['workspaceId', 'tableId', 'rowId'])
    .matches(value => input.safeParse(value).success)
    .map(async ({ input: { eventId, kind, ...value } }) => ({
      id: eventId,
      type: `row.${kind}`,
      output: value
    }))
    .build();
};

export const rowCreated = trigger('created', 'Row Created');
export const rowChanged = trigger('changed', 'Row Changed');
