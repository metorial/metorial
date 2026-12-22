import { parseWithServiceError, SlateTrigger, triggerGroup } from 'slates';
import { DatabaseClient } from '../lib/client';
import { collection, dbId, nativeDatabase, page, tblId } from '../lib/schemas';
import { fail, z } from '../lib/validation';
import { spec } from '../spec';

const resourceId = /^[A-Za-z0-9_-]{1,128}$/;
const selection = z.object({
  databaseId: dbId.regex(resourceId),
  tableId: tblId.regex(resourceId)
});
const date = z.iso.datetime({ offset: true });
const eventSchema = selection.extend({
  event: z.enum(['record.created', 'record.updated']),
  recordId: z.string().min(1),
  timestamp: date
});
type Event = z.infer<typeof eventSchema>;
const timestamps = z.object({ createdAt: date, updatedAt: date });
const checkpoint = selection.extend({ through: z.number().int().nonnegative() });
const pageSize = 100;
const maxPages = 20;
const settleMs = 120_000;
const readSelection = (value: unknown) =>
  parseWithServiceError(selection, value, 'Select an authorized Softr database and table.');
const eventId = (event: Event) =>
  `${event.tableId}:${event.recordId}:${event.event}:${new Date(event.timestamp).toISOString()}`;

// https://docs.softr.io/api/records/list-records
export const recordEvents = triggerGroup(spec, {
  key: 'records',
  name: 'Database Record Events',
  description: 'Watch records created or updated in a selected Softr database table.',
  selectionSchema: selection,
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      const selected = readSelection(ctx.input.selection);
      const { databaseId, tableId } = selected;
      const now = Date.now();
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'Invalid Softr record checkpoint.'
            );
      if (saved && (saved.databaseId !== databaseId || saved.tableId !== tableId))
        fail('The record checkpoint belongs to a different Softr database or table.');

      const through = saved ? now - settleMs : now;
      if (saved && through <= saved.through) return { events: [] };
      const client = new DatabaseClient(ctx.auth);
      const ids = new Set<string>();
      const events: { payload: Event; idempotencyKey: string }[] = [];
      let total: number | undefined;
      let offset = 0;
      for (let pageNumber = 0; pageNumber < maxPages; pageNumber++) {
        const request = { offset, limit: pageSize };
        const result = page(
          await client.listRecords(databaseId, tableId, request),
          tableId,
          request
        );
        if (result.total > maxPages * pageSize)
          fail('This Softr table exceeds the 2,000-record watch limit.', 'inventory_limit');
        if (total !== undefined && result.total !== total)
          fail(
            'The Softr table changed during pagination; progress was not saved.',
            'invalid_page'
          );
        total = result.total;

        for (const record of result.records) {
          if (ids.has(record.recordId))
            fail(
              'Softr repeated a record during pagination; progress was not saved.',
              'invalid_page'
            );
          ids.add(record.recordId);
          const { createdAt, updatedAt } = parseWithServiceError(
            timestamps,
            record,
            'Softr must return valid creation and update timestamps for watched records.'
          );
          const created = Date.parse(createdAt);
          const updated = Date.parse(updatedAt);
          if (!saved) continue;

          const emit = (event: Event['event'], timestamp: string, time: number) => {
            if (time <= saved.through || time > through) return;
            const payload = { ...selected, event, recordId: record.recordId, timestamp };
            events.push({ payload, idempotencyKey: eventId(payload) });
          };
          emit('record.created', createdAt, created);
          if (updated > created) emit('record.updated', updatedAt, updated);
        }

        if (result.nextOffset === undefined) {
          if (ids.size !== total)
            fail(
              'Softr returned an incomplete record inventory; progress was not saved.',
              'invalid_page'
            );
          return { events, updatedState: { ...selected, through } };
        }
        offset = result.nextOffset;
      }
      fail(
        'Softr returned more than 20 record pages; progress was not saved.',
        'inventory_limit'
      );
    }
  })
  .routingMatchers(async ctx =>
    collection(nativeDatabase, await new DatabaseClient(ctx.auth).listDatabases()).map(
      database => ({ databaseId: database.id })
    )
  )
  .build();

const recordTrigger = (event: Event['event'], key: string, name: string) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(recordEvents)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['databaseId', 'tableId', 'recordId'])
    .matches(payload => eventSchema.safeParse(payload).data?.event === event)
    .map(async ({ input }) => ({ type: event, id: eventId(input), output: input }))
    .build();

export const triggers = [
  recordTrigger('record.created', 'record_created', 'Record Created'),
  recordTrigger('record.updated', 'record_updated', 'Record Updated')
];
