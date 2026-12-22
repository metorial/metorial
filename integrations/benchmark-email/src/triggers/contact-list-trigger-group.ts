import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const pageSize = 100;
const maxPages = 10;
const maxContacts = pageSize * maxPages;
const listId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const selectionSchema = z.object({
  listId: listId.meta({
    title: 'Contact list',
    description: 'Benchmark Email Classic list to watch.'
  })
});
const rowSchema = z.object({
  ID: z.string().min(1),
  ContactMasterID: listId,
  CreatedDate: z.string().nullish(),
  Email: z.string().min(1),
  FirstName: z.string().nullish(),
  LastName: z.string().nullish()
});
const pageSchema = z.object({
  Status: z.literal('1'),
  Count: z.coerce.number().int().nonnegative(),
  Data: z.array(rowSchema)
});
const stateSchema = z.object({
  v: z.literal(1),
  accountId: z.string().min(1),
  listId,
  revision: z.int().nonnegative(),
  ids: z.array(z.string().min(1)).max(maxContacts)
});
const outputSchema = z.object({
  id: z.string().min(1),
  listId,
  contactId: z.string().min(1),
  email: z.string().min(1),
  firstName: z.string().optional(),
  lastName: z.string().optional(),
  createdDate: z.string().optional()
});

const scanContacts = async (client: Client, watchedList: string) => {
  const rows = new Map<string, z.infer<typeof rowSchema>>();
  let count: number | undefined;
  for (let pageNumber = 1; pageNumber <= maxPages; pageNumber++) {
    const page = parseWithServiceError(
      pageSchema,
      await client.listContacts(watchedList, {
        pageNumber,
        pageSize,
        filter: '100',
        orderBy: 'email',
        sortOrder: 'ASC'
      }),
      'Benchmark Email returned an invalid contact page.'
    );
    if (page.Count > maxContacts)
      throw createApiServiceError(
        'Choose a contact list with at most 1,000 non-bounced, subscribed contacts.'
      );
    count ??= page.Count;
    if (count !== page.Count || (!page.Data.length && rows.size < count))
      throw createApiServiceError(
        'The Benchmark Email list changed during the scan. Retry the scan.'
      );
    for (const row of page.Data) {
      if (row.ContactMasterID !== watchedList || rows.has(row.ID))
        throw createApiServiceError('Benchmark Email returned inconsistent list membership.');
      rows.set(row.ID, row);
    }
    if (rows.size > count)
      throw createApiServiceError(
        'Benchmark Email returned more contacts than its reported count.'
      );
    if (rows.size === count) return rows;
  }
  throw createApiServiceError(
    'Benchmark Email did not return the full contact list within ten pages.'
  );
};

export const contactListEvents = triggerGroup(spec, {
  key: 'contact_list_events',
  name: 'Contact List Events',
  description: 'Detects contacts newly visible on a selected Classic contact list.',
  selectionSchema,
  eventSchema: outputSchema
})
  .selectionOptions({
    listId: {
      list: async ({ auth, input }) => {
        const pageNumber = parseWithServiceError(
          z.int().positive(),
          input.pageToken ?? 1,
          'Invalid Benchmark Email list page number.'
        );
        const page = parseWithServiceError(
          z.object({
            Status: z.literal('1'),
            Count: z.coerce.number().int().nonnegative(),
            Data: z.array(z.object({ ID: listId, Name: z.string().min(1) }))
          }),
          await new Client(auth).listContactLists({
            pageNumber,
            pageSize,
            searchFilter: input.query?.trim() || undefined
          }),
          'Benchmark Email returned an invalid list page.'
        );
        return {
          options: page.Data.map(row => ({ value: row.ID, label: row.Name })),
          nextPageToken:
            page.Data.length && pageNumber * pageSize < page.Count ? pageNumber + 1 : null
        };
      }
    }
  })
  .routingMatchers(async ({ auth }) => [
    { accountId: (await new Client(auth).getProfile()).clientId }
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ({ auth, input }) => {
      const { listId: watchedList } = parseWithServiceError(
        selectionSchema,
        input.selection,
        'Select a Benchmark Email Classic contact list.'
      );
      const previous =
        input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              input.state,
              'The saved contact checkpoint is invalid.'
            );
      const client = new Client(auth);
      const accountId = (await client.getProfile()).clientId;
      if (previous && (previous.accountId !== accountId || previous.listId !== watchedList))
        throw createApiServiceError(
          'The saved checkpoint belongs to a different Benchmark Email account or list.'
        );
      const rows = await scanContacts(client, watchedList);
      const revision = (previous?.revision ?? 0) + 1;
      const events: { idempotencyKey: string; payload: z.infer<typeof outputSchema> }[] = [];
      if (previous) {
        const known = new Set(previous.ids);
        for (const row of rows.values()) {
          if (known.has(row.ID)) continue;
          const id = createHash('sha256')
            .update(JSON.stringify([accountId, watchedList, row.ID, revision]))
            .digest('hex');
          events.push({
            idempotencyKey: id,
            payload: {
              id,
              listId: watchedList,
              contactId: row.ID,
              email: row.Email,
              firstName: row.FirstName ?? undefined,
              lastName: row.LastName ?? undefined,
              createdDate: row.CreatedDate ?? undefined
            }
          });
        }
      }
      return {
        events,
        updatedState: { v: 1, accountId, listId: watchedList, revision, ids: [...rows.keys()] }
      };
    }
  })
  .build();

export const contactDetected = SlateTrigger.create(spec, {
  key: 'contact_detected',
  name: 'Contact Detected on List',
  description: 'Fires when a contact becomes visible on the selected list between scans.'
})
  .triggerGroup(contactListEvents)
  .input(outputSchema)
  .output(outputSchema)
  .eventAttributes(['listId', 'contactId'])
  .matches(payload => outputSchema.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'contact.detected', id: input.id, output: input }))
  .build();
