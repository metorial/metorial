import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { GigasheetClient } from '../lib/client';
import { spec } from '../spec';

const handle = z.string().regex(/^[a-f0-9_]{1,128}$/);
const selection = z.object({
  sheetHandle: handle.describe('Handle of the sheet to watch. Find it with List Files.')
});
const auditEntry = z.object({
  Id: z.string().min(1),
  FileUuid: handle,
  Timestamp: z.iso.datetime({ offset: true }),
  User: z.string().optional(),
  Action: z.looseObject({
    category: z.enum(['Create', 'Update', 'Delete']),
    type: z.string().optional(),
    message: z.string().optional()
  })
});
const pageSchema = z.object({
  entries: z.array(auditEntry),
  success: z.literal(true).optional()
});
const eventSchema = z.object({
  sheetHandle: handle,
  activityId: z.string().min(1),
  occurredAt: z.iso.datetime({ offset: true }),
  user: z.string().optional(),
  category: auditEntry.shape.Action.shape.category,
  action: auditEntry.shape.Action
});
const eventId = (row: z.infer<typeof eventSchema>) => `${row.sheetHandle}:${row.activityId}`;
const pageSize = 100;
const pageLimit = 5;

export const sheetHistory = triggerGroup(spec, {
  key: 'sheet_history',
  name: 'Sheet History',
  description: 'Watch recorded changes to the underlying data of a Gigasheet sheet.',
  selectionSchema: selection,
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      let { sheetHandle } = parseWithServiceError(
        selection,
        ctx.input.selection,
        'Select a Gigasheet sheet handle.'
      );
      let client = new GigasheetClient({ token: ctx.auth.token });
      let now = Date.now();
      let from = now - 60 * 60 * 1000;
      let query = { Start: new Date(from).toISOString(), End: new Date(now).toISOString() };
      let events = new Map<string, z.infer<typeof eventSchema>>();
      // Page numbers do not promise a stable snapshot; overlap one hour every
      // time instead of committing an upper bound as if coverage were complete.
      for (let page = 0; page < pageLimit; page++) {
        let { entries } = parseWithServiceError(
          pageSchema,
          await client.listSheetAuditWindow(sheetHandle, {
            ...query,
            Page: page,
            PageSize: pageSize
          }),
          'Gigasheet returned an invalid sheet history page.'
        );
        for (let row of entries) {
          if (row.FileUuid !== sheetHandle) {
            throw createApiServiceError('Gigasheet returned history from a different sheet.');
          }
          let timestamp = Date.parse(row.Timestamp);
          if (timestamp < from || timestamp > now) continue;
          let output = {
            sheetHandle,
            activityId: row.Id,
            occurredAt: row.Timestamp,
            user: row.User,
            category: row.Action.category,
            action: row.Action
          };
          events.set(eventId(output), output);
        }
        if (entries.length < pageSize) break;
        if (page === pageLimit - 1) ctx.warn('gigasheet_sheet_history_poll_page_limit');
      }
      return {
        events: [...events].map(([idempotencyKey, payload]) => ({ idempotencyKey, payload }))
      };
    }
  })
  .routingMatchers(async ({ auth }) => [
    {
      connection: createHash('sha256').update(auth.token).digest('hex')
    }
  ])
  .build();

export const activityRecorded = SlateTrigger.create(spec, {
  key: 'sheet_activity_recorded',
  name: 'Sheet Data Change Recorded',
  description: 'Fires for a create, update or delete entry in the selected sheet’s history.'
})
  .triggerGroup(sheetHistory)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['sheetHandle', 'category'])
  .matches(payload => {
    let result = eventSchema.safeParse(payload);
    return result.success && result.data.category === result.data.action.category;
  })
  .map(async ({ input }) => ({
    type: 'sheet.activity_recorded',
    id: eventId(input),
    output: input
  }))
  .build();
