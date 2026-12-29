import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { clientFor } from '../lib/client';
import { spec } from '../spec';

const text = z.string().min(1).max(2048);
const cursor = z.string().min(1).max(4096);
const instant = z.iso.datetime({ offset: true });
const selectionSchema = z.object({
  connectionId: text.describe('Nango connection ID. Use List Connections to find it.'),
  providerConfigKey: text.describe('Integration key from List Connections.'),
  model: text.describe('Synced model name from List Functions.'),
  variant: text.optional().describe('Sync variant, if one is configured.')
});
const actions = ['ADDED', 'UPDATED', 'DELETED'] as const;
const metadata = z.object({
  last_action: z.enum(actions),
  last_modified_at: instant,
  pruned_at: instant.nullish(),
  cursor
});
const row = z.object({
  id: z.union([z.string().min(1), z.number().int()]).optional(),
  _nango_metadata: metadata
});
const output = selectionSchema.extend({
  recordId: z.string().min(1),
  action: z.enum(actions),
  modifiedAt: instant
});
const eventSchema = output.extend({ eventId: z.string() });
const checkpoint = z.object({
  binding: z.string(),
  started: instant,
  cursor: cursor.optional()
});
// Nango rejects a modified_after older than 365 days.
// https://github.com/NangoHQ/nango/blob/master/packages/server/lib/controllers/records/getRecords.ts
const maxLookbackMs = 364 * 24 * 60 * 60_000;
const withinLookback = (started: string) =>
  new Date(Math.max(Date.parse(started), Date.now() - maxLookbackMs)).toISOString();
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const identity = (token: string, origin: string) => ({
  credential: digest(JSON.stringify([origin, token]))
});

// https://nango.dev/docs/reference/backend/http-api/sync/records-list
export const syncedRecords = triggerGroup(spec, {
  key: 'synced_records',
  name: 'Synced Records',
  description:
    'Watch recorded additions, updates, and deletions in a selected Nango sync model.',
  selectionSchema,
  eventSchema
})
  .routingMatchers(async ctx => [identity(ctx.auth.token, clientFor(ctx).baseUrl)])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const selected = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a Nango connection and sync model.'
      );
      const client = clientFor(ctx);
      const binding = digest(JSON.stringify([client.baseUrl, selected]));
      const previous =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'Invalid Nango record checkpoint.'
            );
      if (previous && previous.binding !== binding)
        throw createApiServiceError(
          'The Nango record checkpoint belongs to a different sync target.'
        );
      if (!previous) {
        const started = new Date().toISOString();
        await client.getRecords({ ...selected, modifiedAfter: started, limit: 1 });
        return { events: [], updatedState: { binding, started } };
      }
      let position = previous.cursor;
      const requested = new Set(position === undefined ? [] : [position]);
      const events = new Map<
        string,
        { payload: z.infer<typeof eventSchema>; idempotencyKey: string }
      >();
      for (let page = 0; page < 4; page++) {
        const result = await client.getRecords({
          ...selected,
          ...(position
            ? { cursor: position }
            : { modifiedAfter: withinLookback(previous.started) }),
          limit: 100
        });
        let last = position;
        for (const raw of result.records) {
          const record = parseWithServiceError(
            row,
            raw,
            'Nango returned an invalid synced record change.'
          );
          const info = record._nango_metadata;
          if (info.cursor === position) continue;
          last = info.cursor;
          if (record.id === undefined) {
            if (!info.pruned_at)
              throw createApiServiceError('Nango did not identify a synced record change.');
            ctx.warn('nango_synced_record_payload_pruned');
            continue;
          }
          const eventId = digest(JSON.stringify([client.baseUrl, selected, info.cursor]));
          events.set(eventId, {
            idempotencyKey: eventId,
            payload: {
              ...selected,
              recordId: String(record.id),
              eventId,
              action: info.last_action,
              modifiedAt: info.last_modified_at
            }
          });
        }
        if (result.next_cursor === null) {
          position = last;
          break;
        }
        position = parseWithServiceError(
          cursor,
          result.next_cursor,
          'Nango returned an invalid record cursor.'
        );
        if (requested.has(position))
          throw createApiServiceError('Nango record pagination repeated a cursor.');
        requested.add(position);
      }
      return { events: [...events.values()], updatedState: { ...previous, cursor: position } };
    }
  })
  .build();

export const syncedRecordTriggers = actions.map(action =>
  SlateTrigger.create(spec, {
    key: `synced_record_${action.toLowerCase()}`,
    name: {
      ADDED: 'Synced Record Added',
      UPDATED: 'Synced Record Updated',
      DELETED: 'Synced Record Deleted'
    }[action],
    description: `Runs when Nango reports a synced record was ${action.toLowerCase()}.`
  })
    .triggerGroup(syncedRecords)
    .input(eventSchema)
    .output(output)
    .eventAttributes(['connectionId', 'model', 'recordId'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.action === action;
    })
    .map(async ({ input: { eventId, ...output } }) => ({
      type: `synced_record.${action.toLowerCase()}`,
      id: eventId,
      output
    }))
    .build()
);
