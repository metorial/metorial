import { parseWithServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { clientFor } from '../lib/client';
import { fail, typeName } from '../lib/validation';
import { spec } from '../spec';

const selection = z.object({
  dataType: z
    .string()
    .min(1)
    .max(256)
    .describe('Exposed Bubble Data API type. Use Get API Spec when Swagger is enabled.')
});
const date = z.iso.datetime({ offset: true });
const nativeRecord = z
  .object({
    _id: z.string().min(1),
    'Created Date': date,
    'Modified Date': date
  })
  .passthrough();
const output = selection.extend({
  recordId: z.string().min(1),
  createdAt: date,
  modifiedAt: date,
  record: nativeRecord
});
const eventSchema = output.extend({
  kind: z.enum(['created', 'changed']),
  eventId: z.string()
});
const checkpoint = selection.extend({
  instance: z.string(),
  through: z.number().int().nonnegative()
});
const sources = [
  ['created', 'Created Date'],
  ['changed', 'Modified Date']
] as const;
const pageLimit = 10;

// https://manual.bubble.io/core-resources/api/the-bubble-api/the-data-api/data-api-requests
export const recordEvents = triggerGroup(spec, {
  key: 'record_events',
  name: 'Data Record Events',
  description: 'Watch records created or recently changed in a visible Bubble data type.',
  selectionSchema: selection,
  eventSchema
})
  .routingMatchers(async ctx => [{ instance: clientFor(ctx).baseUrl }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const selected = parseWithServiceError(
        selection,
        ctx.input.selection,
        'Select an exposed Bubble data type.'
      );
      const dataType = typeName(selected.dataType);
      const client = clientFor(ctx);
      const instance = client.baseUrl;
      const readRecord = (value: unknown) =>
        parseWithServiceError(
          nativeRecord,
          value,
          'Bubble must expose Created Date and Modified Date for watched records.'
        );
      const now = Date.now();
      if (ctx.input.state == null) {
        const probe = await client.searchRecords(dataType, { limit: 1 });
        for (const record of probe.results) readRecord(record);
        return { events: [], updatedState: { instance, dataType, through: now } };
      }

      const saved = parseWithServiceError(
        checkpoint,
        ctx.input.state,
        'Invalid Bubble record checkpoint.'
      );
      if (saved.instance !== instance || saved.dataType !== dataType)
        throw fail(
          'The record checkpoint belongs to a different Bubble app, branch, or type.'
        );
      let through = now - 120_000;
      if (through <= saved.through) return { events: [] };
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      for (const [kind, field] of sources) {
        const seen = new Set<string>();
        let cursor = 0;
        let total: number | undefined;
        let latest = saved.through;
        for (let pageNumber = 0; ; pageNumber++) {
          if (pageNumber === pageLimit) {
            // Too many for one poll: close the window before the last row and resume there.
            if (latest - 1 <= saved.through)
              throw fail(
                'Over 1,000 Bubble records share one timestamp window; select a lower-volume type.'
              );
            through = latest - 1;
            break;
          }
          const page = await client.searchRecords(dataType, {
            constraints: [
              {
                key: field,
                constraint_type: 'greater than',
                value: new Date(saved.through).toISOString()
              },
              {
                key: field,
                constraint_type: 'less than',
                value: new Date(through + 1).toISOString()
              }
            ],
            sortField: field,
            cursor,
            limit: 100
          });
          const reportedTotal = page.cursor + page.count + page.remaining;
          if (total !== undefined && reportedTotal !== total)
            throw fail(
              'Bubble changed the matching records during pagination; the watch will retry.'
            );
          total = reportedTotal;
          for (const raw of page.results) {
            const record = readRecord(raw);
            const at = Date.parse(record[field]);
            if (at <= saved.through || at > through || seen.has(record._id))
              throw fail(
                'Bubble returned a duplicate or out-of-window record; the watch will retry.'
              );
            seen.add(record._id);
            latest = at;
            const eventId = JSON.stringify([
              dataType,
              kind,
              record._id,
              new Date(at).toISOString()
            ]);
            events.push({
              idempotencyKey: eventId,
              payload: {
                kind,
                eventId,
                dataType,
                record,
                recordId: record._id,
                createdAt: record['Created Date'],
                modifiedAt: record['Modified Date']
              }
            });
          }
          if (page.nextCursor === undefined) break;
          cursor = page.nextCursor;
        }
      }
      return {
        events: events.filter(
          ({ payload }) =>
            Date.parse(payload.kind === 'created' ? payload.createdAt : payload.modifiedAt) <=
            through
        ),
        updatedState: { instance, dataType, through }
      };
    }
  })
  .build();

const trigger = (kind: 'created' | 'changed', name: string) => {
  const input = eventSchema.extend({ kind: z.literal(kind) });
  return SlateTrigger.create(spec, { key: `record_${kind}`, name })
    .triggerGroup(recordEvents)
    .input(input)
    .output(output)
    .eventAttributes(['dataType', 'recordId'])
    .matches(value => input.safeParse(value).success)
    .map(async ({ input: { kind, eventId, ...value } }) => ({
      id: eventId,
      type: `record.${kind}`,
      output: value
    }))
    .build();
};

export const recordCreated = trigger('created', 'Record Created');
export const recordChanged = trigger('changed', 'Record Changed');
