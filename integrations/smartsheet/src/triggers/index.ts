import {
  createApiServiceError,
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { SmartsheetClient } from '../lib/client';
import { spec } from '../spec';

let overlap = 15 * 60 * 1000;
let maxSheets = 3000;
let timestamp = z.string().refine(value => Number.isFinite(Date.parse(value)));
let sheetSchema = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  permalink: z.string().optional(),
  accessLevel: z.string().optional(),
  createdAt: timestamp,
  modifiedAt: timestamp
});
let listingSchema = z.object({
  totalPages: z.number().int().nonnegative().optional(),
  totalCount: z.number().int().nonnegative().optional(),
  data: z.array(z.unknown())
});
let stateSchema = z.object({
  startedAt: z.number().finite(),
  through: z.number().finite(),
  seen: z.array(seenEntrySchema)
});
let eventSchema = z.object({
  type: z.enum(['sheet.created', 'sheet.updated']),
  sheet: sheetSchema,
  observedAt: timestamp,
  id: z.string()
});
let outputSchema = z.object({
  sheetId: z.string(),
  name: z.string(),
  permalink: z.string().optional(),
  createdAt: timestamp,
  modifiedAt: timestamp,
  observedAt: timestamp
});

export let sheetEvents = triggerGroup(spec, {
  key: 'sheet_events',
  name: 'Sheet Events',
  eventSchema
})
  .routingMatchers(async ctx => [
    {
      userId: String(
        (await new SmartsheetClient({ token: ctx.auth.token }).getCurrentUser()).id
      )
    }
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let now = Date.now();
      if (ctx.input.state === null) {
        return { events: [], updatedState: { startedAt: now, through: now, seen: [] } };
      }
      let state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'The saved Smartsheet checkpoint is invalid.'
      );
      let cutoff = Math.max(state.startedAt, state.through - overlap);
      let seen = new Map(state.seen.map(entry => [entry.key, entry]));
      let client = new SmartsheetClient({ token: ctx.auth.token });
      let events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      // Offset pages can shift when a previously listed sheet is deleted or becomes inaccessible.
      let response = parseWithServiceError(
        listingSchema,
        await client.listSheets({
          includeAll: true,
          modifiedSince: new Date(cutoff).toISOString()
        }),
        'Smartsheet returned an invalid sheet listing.'
      );
      if (response.data.length > maxSheets) {
        ctx.warn('smartsheet_sheet_poll_result_limit');
        throw createApiServiceError(
          'The Smartsheet sheet listing exceeded its polling result limit.'
        );
      }
      if (
        (response.totalPages ?? 0) > 1 ||
        (response.totalCount !== undefined && response.totalCount !== response.data.length)
      ) {
        throw createApiServiceError(
          'Smartsheet did not return the full filtered sheet listing.'
        );
      }
      for (let sheet of parseWithServiceError(
        z.array(sheetSchema),
        response.data,
        'Smartsheet returned invalid sheet records.'
      )) {
        let created = Date.parse(sheet.createdAt);
        let modified = Date.parse(sheet.modifiedAt);
        let emit = (type: 'sheet.created' | 'sheet.updated', at: number) => {
          if (at <= state.startedAt || at < cutoff || at > now) return;
          let id = `${type}:${sheet.id}:${at}`;
          if (seen.has(id)) return;
          seen.set(id, { key: id, at });
          events.push({
            payload: { type, sheet, observedAt: new Date(at).toISOString(), id },
            idempotencyKey: id
          });
        };
        emit('sheet.created', created);
        if (modified > created) emit('sheet.updated', modified);
      }
      return {
        events: events.sort((a, b) =>
          a.payload.observedAt.localeCompare(b.payload.observedAt)
        ),
        updatedState: {
          ...state,
          through: now,
          seen: pruneSeenEntries(seen.values(), {
            cutoff: now - overlap,
            maxEntries: 2 * maxSheets
          })
        }
      };
    }
  })
  .build();

let sheetTrigger = (
  key: 'sheet_created' | 'sheet_updated',
  name: string,
  type: 'sheet.created' | 'sheet.updated'
) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(sheetEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['sheetId'])
    .matches(payload => {
      let event = eventSchema.safeParse(payload);
      return event.success && event.data.type === type;
    })
    .map(async ({ input: { sheet, id, type, observedAt } }) => ({
      id,
      type,
      output: {
        sheetId: String(sheet.id),
        name: sheet.name,
        permalink: sheet.permalink,
        createdAt: sheet.createdAt,
        modifiedAt: sheet.modifiedAt,
        observedAt
      }
    }))
    .build();

export let sheetCreated = sheetTrigger('sheet_created', 'Sheet Created', 'sheet.created');
export let sheetUpdated = sheetTrigger('sheet_updated', 'Sheet Updated', 'sheet.updated');
