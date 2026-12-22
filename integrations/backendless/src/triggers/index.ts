import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { BackendlessClient } from '../lib/client';
import { spec } from '../spec';

const tableName = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,44}$/);
// Imported STRING_ID values are opaque, and never enter the query expression.
const objectId = z.string().min(1);
const timestamp = z.number().int().nonnegative().max(8.64e15);
const selectionSchema = z.object({
  tableName: tableName.describe('Table name as shown in the Backendless Data console.')
});
const rowSchema = z.object({ objectId, created: timestamp });
const rowsSchema = z.array(rowSchema).max(100);
const ownerSchema = z.object({
  applicationId: z.string().trim().min(1),
  region: z.enum(['us', 'eu', 'sa'])
});
const stateSchema = ownerSchema.extend({
  tableName,
  from: timestamp,
  offset: z.number().int().nonnegative()
});
const eventSchema = z.object({ tableName, objectId, createdAt: z.iso.datetime() });
const key = (event: z.infer<typeof eventSchema>) =>
  JSON.stringify([event.tableName, event.objectId]);

export const objectEvents = triggerGroup(spec, {
  key: 'objects',
  name: 'Table Objects',
  description: 'Creation of objects in a selected Backendless database table.',
  eventSchema,
  selectionSchema
})
  .routingMatchers(async ctx => [
    { applicationId: ctx.auth.applicationId, region: ctx.config.region ?? 'us' }
  ])
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      if (ctx.config.subdomain) {
        throw createApiServiceError(
          'Use the regional endpoint with the application ID and REST API key for object notifications.'
        );
      }
      const owner = parseWithServiceError(
        ownerSchema,
        { applicationId: ctx.auth.applicationId, region: ctx.config.region ?? 'us' },
        'Reconnect the Backendless application.'
      );
      const selection = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Choose a Backendless table for object notifications.'
      );
      if (ctx.input.state == null) {
        return {
          events: [],
          updatedState: { ...owner, ...selection, from: Date.now(), offset: 0 }
        };
      }
      const state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'Invalid Backendless object polling state.'
      );
      if (
        state.applicationId !== owner.applicationId ||
        state.region !== owner.region ||
        state.tableName !== selection.tableName
      ) {
        throw createApiServiceError(
          'Backendless poll state does not match the application and table.'
        );
      }
      const end = Date.now() - 60_000;
      if (end <= state.from) return { events: [] };
      const client = new BackendlessClient({ ...owner, token: ctx.auth.token });
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let { from, offset } = state;
      const seen = new Set<string>();

      for (let page = 0; page < 5; page++) {
        const rows = parseWithServiceError(
          rowsSchema,
          await client.queryObjects(selection.tableName, {
            where: `created >= ${from} AND created < ${end}`,
            sortBy: ['created', 'objectId'],
            props: ['created', 'objectId'],
            pageSize: 100,
            offset
          }),
          'Backendless returned invalid object metadata.'
        );
        for (const row of rows) {
          if (row.created < from || row.created >= end || seen.has(row.objectId)) {
            throw createApiServiceError(
              'Backendless returned objects outside the expected page.'
            );
          }
          seen.add(row.objectId);
          const payload = {
            tableName: selection.tableName,
            objectId: row.objectId,
            createdAt: new Date(row.created).toISOString()
          };
          events.push({ payload, idempotencyKey: key(payload) });
          // Use the documented numeric date filter; only offset rows sharing one timestamp.
          offset = row.created === from ? offset + 1 : 1;
          from = row.created;
        }
        if (rows.length < 100) {
          return { events, updatedState: { ...owner, ...selection, from: end, offset: 0 } };
        }
      }
      return { events, updatedState: { ...owner, ...selection, from, offset } };
    }
  })
  .build();

export const objectCreated = SlateTrigger.create(spec, {
  key: 'object_created',
  name: 'Object Created',
  description: 'A new object was observed in the selected database table.'
})
  .triggerGroup(objectEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['tableName', 'objectId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ctx => ({ type: 'object.created', id: key(ctx.input), output: ctx.input }))
  .build();
