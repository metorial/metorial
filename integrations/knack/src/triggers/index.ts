import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { KnackClient, resolveApplicationId } from '../lib/client';
import { spec } from '../spec';

const PER_PAGE = 1000;
const PAGE_BUDGET = 10;

const selectionSchema = z.object({
  objectKey: z
    .string()
    .min(1)
    .describe('Object key such as object_1. Find it with get_app_metadata.'),
  autoIncrementFieldKey: z
    .string()
    .min(1)
    .describe(
      'Key of an Auto Increment field on that object, such as field_10. Add one in the Knack builder if the object has none.'
    )
});
const stateSchema = z.object({ identity: z.string(), last: z.number() });
const eventSchema = z.object({
  eventId: z.string(),
  objectKey: z.string(),
  recordId: z.string(),
  autoIncrement: z.number(),
  record: z.record(z.string(), z.unknown())
});

export const recordEvents = triggerGroup(spec, {
  key: 'record_events',
  name: 'Record Events',
  eventSchema,
  selectionSchema
})
  .routingMatchers(async ctx => [
    { applicationId: resolveApplicationId(ctx.auth, ctx.config) }
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { objectKey, autoIncrementFieldKey } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection ?? {},
        'Select a Knack object and its Auto Increment field.'
      );
      const applicationId = resolveApplicationId(ctx.auth, ctx.config);
      const identity = seenEntryKey(
        JSON.stringify([applicationId, objectKey, autoIncrementFieldKey])
      );
      let state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved Knack record checkpoint is invalid.'
            );
      // Another object or field is selected, so start over from its newest record.
      if (state && state.identity !== identity) state = null;

      const client = new KnackClient({
        applicationId,
        token: ctx.auth.token,
        authMode: ctx.auth.authMode
      });
      const found = new Map<
        string,
        { number: number; record: Record<string, unknown> & { id?: unknown } }
      >();
      let last = state?.last ?? 0;
      let complete = false;
      for (let page = 1; page <= PAGE_BUDGET && !complete; page++) {
        const response = await client.listObjectRecords(objectKey, {
          page,
          rowsPerPage: state ? PER_PAGE : 1,
          sortField: autoIncrementFieldKey,
          sortOrder: 'desc'
        });
        complete = !state || page >= response.totalPages;
        for (const record of response.records) {
          const raw =
            record[`${autoIncrementFieldKey}_raw`] ?? record[autoIncrementFieldKey] ?? '';
          const number = raw === '' ? Number.NaN : Number(raw);
          if (!Number.isFinite(number)) {
            if (raw === '') continue;
            throw createApiServiceError('The selected Knack field is not an Auto Increment.');
          }
          if (state && number <= state.last) {
            complete = true;
            continue;
          }
          last = Math.max(last, number);
          if (state && typeof record.id === 'string') found.set(record.id, { number, record });
        }
        if (!response.records.length) complete = true;
      }
      if (!complete)
        ctx.warn({
          message:
            'More new Knack records arrived than one check can read; some were skipped.',
          reason: 'knack_record_page_budget'
        });
      return {
        events: [...found]
          .sort(([, a], [, b]) => a.number - b.number)
          .map(([recordId, { number, record }]) => {
            const eventId = `${identity}:${recordId}`;
            return {
              idempotencyKey: eventId,
              payload: { eventId, objectKey, recordId, autoIncrement: number, record }
            };
          }),
        updatedState: { identity, last }
      };
    }
  })
  .build();

export const recordCreated = SlateTrigger.create(spec, {
  key: 'record_created',
  name: 'Record Created',
  description: 'A new record is added to the selected object.'
})
  .triggerGroup(recordEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['objectKey', 'recordId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'record.created', id: input.eventId, output: input }))
  .build();
