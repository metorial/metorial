import { createHash } from 'node:crypto';
import {
  assertNewPageToken,
  buildApiServiceError,
  createApiServiceError,
  getApiErrorResponseWithBody,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { SharePointClient, validateListDeltaLink } from '../lib/client';
import { spec } from '../spec';
import {
  deltaItemSchema,
  listItemEventSchema,
  listItemOutputSchema,
  listSelectionSchema
} from './event-schemas';

let pageBudget = 4;
let cursorHistoryLimit = 32;
let link = z.string().min(1).max(8192);
let hashSchema = z.string().regex(/^[a-f0-9]{64}$/);
let identity = z.object({ id: z.string().min(1).max(256) });
let stateSchema = listSelectionSchema.extend({
  accountId: identity.shape.id,
  cursor: link,
  windowId: hashSchema,
  visited: z.array(hashSchema).max(cursorHistoryLimit).optional()
});
let pageSchema = z.object({
  value: z.array(deltaItemSchema).max(1000),
  '@odata.nextLink': link.optional(),
  '@odata.deltaLink': link.optional()
});
let optionSchema = z.object({
  id: z.string().min(1),
  displayName: z.string().nullish(),
  name: z.string().nullish(),
  webUrl: z.string().nullish()
});
let optionsSchema = z.object({
  value: z.array(optionSchema),
  '@odata.nextLink': link.optional()
});

let hash = (value: string) => createHash('sha256').update(value).digest('hex');
let getAccountId = async (client: SharePointClient) =>
  parseWithServiceError(
    identity,
    await client.getCurrentUser(),
    'Microsoft Graph did not return the signed-in user ID.',
    {
      reason: 'sharepoint_poll_identity_missing'
    }
  ).id;

let optionPageToken = (input: unknown) =>
  input == null
    ? undefined
    : parseWithServiceError(link, input, 'Invalid SharePoint selection page token.', {
        reason: 'sharepoint_selection_page_invalid'
      });

let selectionPage = (data: unknown, idSchema: z.ZodType<string>, query?: string) => {
  let page = parseWithServiceError(optionsSchema, data, 'Invalid SharePoint selection page.', {
    reason: 'sharepoint_selection_page_invalid'
  });
  let options: { value: string; label: string }[] = [];
  for (let entry of page.value) {
    let id = idSchema.safeParse(entry.id);
    if (!id.success) continue;
    let label = entry.displayName || entry.name || entry.id;
    if (query && !label.toLowerCase().includes(query.toLowerCase())) continue;
    options.push({ value: id.data, label });
  }
  return { options, nextPageToken: page['@odata.nextLink'] ?? null };
};

let graphError = (error: unknown, operation: string, reason: string) =>
  buildApiServiceError(error, {
    providerLabel: 'Microsoft Graph',
    operation,
    reason,
    extractResponse: getApiErrorResponseWithBody,
    nestedKeys: ['error', 'details']
  });

export let listEvents = triggerGroup(spec, {
  key: 'list_events',
  name: 'SharePoint List Item Changes',
  description: 'Check the selected SharePoint list or document library for item changes.',
  selectionSchema: listSelectionSchema,
  eventSchema: listItemEventSchema
})
  .selectionOptions({
    siteId: {
      list: async ctx => {
        let client = new SharePointClient(ctx.auth.token);
        let query = ctx.input.query?.trim();
        let cursor = optionPageToken(ctx.input.pageToken);
        try {
          let data =
            query || cursor
              ? await client.searchSites(query ?? '', cursor)
              : { value: [await client.getRootSite()] };
          return selectionPage(data, listSelectionSchema.shape.siteId);
        } catch (error) {
          throw graphError(
            error,
            'find SharePoint sites',
            'sharepoint_selection_sites_failed'
          );
        }
      }
    },
    listId: {
      list: async ctx => {
        let site = listSelectionSchema.shape.siteId.safeParse(ctx.input.selection.siteId);
        if (!site.success) return { options: [], nextPageToken: null };
        try {
          let client = new SharePointClient(ctx.auth.token);
          let data = await client.listLists(site.data, optionPageToken(ctx.input.pageToken));
          return selectionPage(
            data,
            listSelectionSchema.shape.listId,
            ctx.input.query?.trim()
          );
        } catch (error) {
          throw graphError(
            error,
            'find SharePoint lists',
            'sharepoint_selection_lists_failed'
          );
        }
      }
    }
  })
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let selection = parseWithServiceError(
        listSelectionSchema,
        ctx.input.selection,
        'Select a SharePoint site and list for this callback.',
        { reason: 'sharepoint_list_selection_invalid' }
      );
      let siteId = selection.siteId.toLowerCase();
      let listId = selection.listId.toLowerCase();
      try {
        let client = new SharePointClient(ctx.auth.token);
        let accountId = await getAccountId(client);
        let saved =
          ctx.input.state == null
            ? undefined
            : parseWithServiceError(
                stateSchema,
                ctx.input.state,
                'Invalid SharePoint checkpoint.',
                {
                  reason: 'sharepoint_list_delta_state_invalid'
                }
              );
        if (
          saved &&
          (saved.accountId !== accountId || saved.siteId !== siteId || saved.listId !== listId)
        ) {
          throw createApiServiceError(
            'The SharePoint checkpoint belongs to a different account or list.',
            {
              reason: 'sharepoint_list_delta_scope_mismatch'
            }
          );
        }

        let read = async (cursor?: string) => {
          let page = parseWithServiceError(
            pageSchema,
            await client.getListItemsDelta(siteId, listId, cursor),
            'Microsoft Graph returned an invalid SharePoint list delta page.',
            { reason: 'sharepoint_list_delta_page_invalid' }
          );
          let next = page['@odata.nextLink'];
          let delta = page['@odata.deltaLink'];
          let continuation = next ?? delta;
          if (!continuation || (next && delta)) {
            throw createApiServiceError(
              'Microsoft Graph did not return one SharePoint list continuation.',
              {
                reason: 'sharepoint_list_delta_page_invalid'
              }
            );
          }
          validateListDeltaLink(continuation, siteId, listId);
          return { items: page.value, next, delta };
        };
        let baseline = async () => {
          let page = await read();
          if (!page.delta || page.items.length) {
            throw createApiServiceError(
              'Microsoft Graph did not return a fresh SharePoint checkpoint.',
              {
                reason: 'sharepoint_list_delta_baseline_invalid'
              }
            );
          }
          return page.delta;
        };
        if (!saved) {
          let cursor = await baseline();
          return {
            events: [],
            updatedState: { accountId, siteId, listId, cursor, windowId: hash(cursor) }
          };
        }

        let cursor = saved.cursor;
        let seen = new Set(saved.visited);
        seen.add(hash(validateListDeltaLink(cursor, siteId, listId)));
        let latest = new Map<string, z.infer<typeof deltaItemSchema>>();
        let complete = false;
        for (let index = 0; index < pageBudget && !complete; index++) {
          let page: Awaited<ReturnType<typeof read>>;
          try {
            page = await read(cursor);
          } catch (error) {
            if (getUpstreamErrorStatus(error) !== 410) throw error;
            ctx.warn({
              reason: 'sharepoint_list_delta_expired',
              message:
                'Microsoft Graph expired the SharePoint list checkpoint. Starting from the current state; changes in the gap cannot be recovered.'
            });
            cursor = await baseline();
            complete = true;
            break;
          }
          for (let item of page.items) latest.set(item.id, item);
          if (page.next) {
            assertNewPageToken(
              seen,
              hash(validateListDeltaLink(page.next, siteId, listId)),
              () =>
                createApiServiceError('Microsoft Graph repeated a SharePoint delta page.', {
                  reason: 'sharepoint_list_delta_page_repeated'
                })
            );
            cursor = page.next;
          } else if (page.delta) {
            complete = true;
            cursor = page.delta;
          }
        }
        let events: {
          payload: z.infer<typeof listItemEventSchema>;
          idempotencyKey: string;
        }[] = [];
        for (let item of latest.values()) {
          let type: z.infer<typeof listItemEventSchema>['type'] = item.deleted
            ? 'list_item.deleted'
            : 'list_item.changed';
          let version = item.deleted
            ? saved.windowId
            : (item.eTag ?? item.lastModifiedDateTime ?? saved.windowId);
          let eventId = hash(JSON.stringify([type, siteId, listId, item.id, version]));
          events.push({
            idempotencyKey: eventId,
            payload: {
              type,
              eventId,
              item: {
                siteId,
                listId,
                itemId: item.id,
                title: item.fields?.Title ?? undefined,
                webUrl: item.webUrl ?? undefined,
                createdDateTime: item.createdDateTime ?? undefined,
                lastModifiedDateTime: item.lastModifiedDateTime ?? undefined,
                eTag: item.eTag ?? undefined
              }
            }
          });
        }
        return {
          events,
          updatedState: {
            accountId,
            siteId,
            listId,
            cursor,
            windowId: complete ? hash(cursor) : saved.windowId,
            visited: complete ? undefined : [...seen].slice(-cursorHistoryLimit)
          }
        };
      } catch (error) {
        throw graphError(
          error,
          'check SharePoint list item changes',
          'sharepoint_list_delta_poll_failed'
        );
      }
    }
  })
  .routingMatchers(async ctx => [
    { accountId: await getAccountId(new SharePointClient(ctx.auth.token)) }
  ])
  .build();

let trigger = (
  key: string,
  name: string,
  description: string,
  type: z.infer<typeof listItemEventSchema>['type']
) =>
  SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(listEvents)
    .input(listItemEventSchema)
    .output(listItemOutputSchema)
    .eventAttributes(['siteId', 'listId', 'itemId'])
    .matches(payload => {
      let parsed = listItemEventSchema.safeParse(payload);
      return parsed.success && parsed.data.type === type;
    })
    .map(async ({ input }) => ({ type, id: input.eventId, output: input.item }))
    .build();

export let listItemChanged = trigger(
  'list_item_changed',
  'SharePoint List Item Added or Changed',
  'An item was added or changed in the selected SharePoint list or document library.',
  'list_item.changed'
);
export let listItemDeleted = trigger(
  'list_item_deleted',
  'SharePoint List Item Removed',
  'An item was reported removed from the selected SharePoint list or document library.',
  'list_item.deleted'
);
