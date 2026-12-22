import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { createClient, type NinoxRecord } from '../lib/client';
import { spec } from '../spec';

const PER_PAGE = 250;
const PAGE_BUDGET = 20;

const selectionSchema = z.object({
  teamId: z.string().min(1).describe('Team ID. Find it with list_teams.'),
  databaseId: z.string().min(1).describe('Database ID. Find it with list_databases.'),
  tableId: z.string().min(1).describe('Table ID. Find it with get_table_schema.')
});
const rowSchema = z.object({
  id: z.number().int(),
  sequence: z.number().int().nullish(),
  createdAt: z.string().nullish(),
  modifiedAt: z.string().nullish(),
  fields: z.record(z.string(), z.unknown()).nullish()
});
const count = z.number().int().nonnegative();
const stateSchema = z.object({
  identity: z.string(),
  sequence: count,
  maxId: count,
  pending: z.object({ page: count, head: count, maxId: count }).optional()
});
const eventSchema = z.object({
  kind: z.enum(['created', 'updated']),
  eventId: z.string(),
  teamId: z.string(),
  databaseId: z.string(),
  tableId: z.string(),
  recordId: z.number().int(),
  sequence: z.number().int().nullable(),
  createdAt: z.string().nullable(),
  modifiedAt: z.string().nullable(),
  fields: z.record(z.string(), z.unknown())
});

const parseRows = (rows: NinoxRecord[]) =>
  parseWithServiceError(z.array(rowSchema), rows, 'Ninox returned an invalid record list.');

export const recordEvents = triggerGroup(spec, {
  key: 'record_events',
  name: 'Record Events',
  eventSchema,
  selectionSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { teamId, databaseId, tableId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection ?? {},
        'Select a Ninox team, database, and table to watch.'
      );
      const identity = JSON.stringify([teamId, databaseId, tableId]);
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved Ninox record checkpoint is invalid.'
            );
      if (state && state.identity !== identity)
        throw createApiServiceError('The saved Ninox checkpoint belongs to another table.');

      const client = createClient(ctx);
      const list = async (params: Parameters<typeof client.listRecords>[3]) =>
        parseRows(await client.listRecords(teamId, databaseId, tableId, params));

      let head = state?.pending?.head;
      if (head === undefined) {
        const [latest] = await list({ updated: true, perPage: 1 });
        head = Math.max(latest?.sequence ?? 0, state?.sequence ?? 0);
      }
      if (!state) {
        const [newest] = await list({ new: true, perPage: 1 });
        return {
          events: [],
          updatedState: { identity, sequence: head, maxId: newest?.id ?? 0 }
        };
      }

      let maxId = state.pending?.maxId ?? state.maxId;
      let page = state.pending?.page ?? 0;
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      for (let fetched = 0; fetched < PAGE_BUDGET; fetched++, page++) {
        const rows = await list({ sinceSq: state.sequence, page, perPage: PER_PAGE });
        for (const row of rows) {
          maxId = Math.max(maxId, row.id);
          const kind = row.id > state.maxId ? ('created' as const) : ('updated' as const);
          const eventId = `${identity}:${row.id}:${row.sequence ?? row.modifiedAt ?? ''}`;
          events.push({
            idempotencyKey: eventId,
            payload: {
              kind,
              eventId,
              teamId,
              databaseId,
              tableId,
              recordId: row.id,
              sequence: row.sequence ?? null,
              createdAt: row.createdAt ?? null,
              modifiedAt: row.modifiedAt ?? null,
              fields: row.fields ?? {}
            }
          });
        }
        if (rows.length < PER_PAGE)
          return { events, updatedState: { identity, sequence: head, maxId } };
      }
      return {
        events,
        updatedState: {
          identity,
          sequence: state.sequence,
          maxId: state.maxId,
          pending: { page, head, maxId }
        }
      };
    }
  })
  .build();

const recordTrigger = (kind: 'created' | 'updated', name: string, description: string) =>
  SlateTrigger.create(spec, { key: `record_${kind}`, name, description })
    .triggerGroup(recordEvents)
    .input(eventSchema)
    .output(eventSchema.omit({ kind: true }))
    .eventAttributes(['tableId', 'recordId'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.kind === kind;
    })
    .map(async ({ input: { kind: _, ...output } }) => ({
      type: `record.${kind}`,
      id: output.eventId,
      output
    }))
    .build();

export const recordCreated = recordTrigger(
  'created',
  'Record Created',
  'A new record appears in the selected table.'
);
export const recordUpdated = recordTrigger(
  'updated',
  'Record Updated',
  'An existing record in the selected table changes.'
);
