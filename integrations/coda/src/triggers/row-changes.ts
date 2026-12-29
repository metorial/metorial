import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { codaServiceError } from '../lib/errors';
import { spec } from '../spec';

let selectionSchema = z.object({
  docId: z
    .string()
    .regex(/^[A-Za-z0-9_-]+$/)
    .describe('Coda doc ID from List Docs.'),
  tableId: z
    .string()
    .regex(/^grid-[A-Za-z0-9_-]+$/)
    .describe('Base table ID from List Tables.')
});
let token = z.string().min(1);
let whoami = z.object({ loginId: z.string().min(1) });
let stateSchema = selectionSchema.extend({
  accountId: z.string(),
  syncToken: token.optional(),
  pageToken: token.optional()
});
let row = z.object({
  type: z.literal('row'),
  id: z.string().min(1),
  name: z.string(),
  browserLink: z.string(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
  values: z.record(z.string(), z.unknown())
});
let pageSchema = z.object({
  items: z.array(row),
  nextPageToken: token.optional(),
  nextSyncToken: token.optional()
});
let output = selectionSchema.extend({
  rowId: z.string(),
  name: z.string(),
  url: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  values: z.record(z.string(), z.unknown())
});
let eventSchema = output.extend({ accountId: z.string() });
let getAccountId = async (client: Client) =>
  parseWithServiceError(whoami, await client.whoami(), 'Invalid Coda account.').loginId;
let eventId = (event: z.infer<typeof eventSchema>) =>
  JSON.stringify([event.accountId, event.docId, event.tableId, event.rowId, event.updatedAt]);

export let rowChanges = triggerGroup(spec, {
  key: 'row_changes',
  name: 'Table Row Changes',
  description: 'Watch inserted or updated rows returned by the Coda table change query.',
  selectionSchema,
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let selection = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a Coda doc and base table.'
      );
      let client = new Client(ctx.auth);
      let accountId = await getAccountId(client);
      if (ctx.input.state == null) {
        let table = parseWithServiceError(
          z.object({ id: z.string(), tableType: z.literal('table') }),
          await client.getTable(selection.docId, selection.tableId),
          'Select a Coda base table rather than a view.'
        );
        if (table.id !== selection.tableId) {
          throw codaServiceError('The selected Coda table does not match the requested ID.');
        }
      }
      let state =
        ctx.input.state == null
          ? { ...selection, accountId }
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid Coda row checkpoint.'
            );
      if (
        state.accountId !== accountId ||
        state.docId !== selection.docId ||
        state.tableId !== selection.tableId
      ) {
        throw codaServiceError(
          'The Coda row checkpoint belongs to a different account or table.'
        );
      }

      let { syncToken, pageToken } = state;
      let visited = new Set([pageToken]);
      let events = new Map<
        string,
        { payload: z.infer<typeof eventSchema>; idempotencyKey: string }
      >();
      for (let count = 0; count < 4; count++) {
        // Per List Rows, use the page token to continue the same query. Commit
        // the next sync token only when that query has no unread pages.
        let page = parseWithServiceError(
          pageSchema,
          await client.listRows(
            selection.docId,
            selection.tableId,
            pageToken ? { pageToken } : { limit: 100, visibleOnly: false, syncToken }
          ),
          'Invalid Coda row change page.'
        );
        if (syncToken) {
          for (let item of page.items) {
            let payload = {
              ...selection,
              // The login ID is an email address; keep it out of the event ID.
              accountId: seenEntryKey(accountId),
              rowId: item.id,
              name: item.name,
              url: item.browserLink,
              createdAt: item.createdAt,
              updatedAt: item.updatedAt,
              values: item.values
            };
            let idempotencyKey = eventId(payload);
            events.set(idempotencyKey, { payload, idempotencyKey });
          }
        }
        pageToken = page.nextPageToken;
        if (!pageToken) {
          if (!page.nextSyncToken)
            throw codaServiceError('Coda did not return a row sync token.');
          syncToken = page.nextSyncToken;
          break;
        }
        if (visited.has(pageToken))
          throw codaServiceError('The Coda page token did not advance.');
        visited.add(pageToken);
      }
      return {
        events: [...events.values()],
        updatedState: { ...selection, accountId, syncToken, pageToken }
      };
    }
  })
  .routingMatchers(async ctx => [{ accountId: await getAccountId(new Client(ctx.auth)) }])
  .build();

export let rowChanged = SlateTrigger.create(spec, {
  key: 'row_changed',
  name: 'Table Row Changed'
})
  .triggerGroup(rowChanges)
  .input(eventSchema)
  .output(output)
  .eventAttributes(['docId', 'tableId', 'rowId'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ctx => {
    let { accountId: _, ...output } = ctx.input;
    return { type: 'row.changed', id: eventId(ctx.input), output };
  })
  .build();
