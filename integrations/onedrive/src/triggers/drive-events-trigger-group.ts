import { createHash } from 'node:crypto';
import {
  assertNewPageToken,
  buildApiServiceError,
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client, validateDriveDeltaLink } from '../lib/client';
import { spec } from '../spec';
import { deltaItemSchema, driveItemEventSchema, driveItemOutputSchema } from './event-schemas';

let pageBudget = 4;
let cursorHistoryLimit = 32;
let link = z.string().min(1).max(8192);
let hashSchema = z.string().regex(/^[a-f0-9]{64}$/);
let stateSchema = z.object({
  driveId: driveItemOutputSchema.shape.driveId,
  cursor: link,
  windowId: hashSchema,
  visited: z.array(hashSchema).max(cursorHistoryLimit).optional()
});
let pageSchema = z.object({
  value: z.array(deltaItemSchema).max(1000),
  '@odata.nextLink': link.optional(),
  '@odata.deltaLink': link.optional()
});

let hash = (value: string) => createHash('sha256').update(value).digest('hex');
let getDriveId = async (client: Client) =>
  parseWithServiceError(
    driveItemOutputSchema.shape.driveId,
    (await client.getDrive()).id,
    'Microsoft Graph did not return the default OneDrive ID.',
    { reason: 'onedrive_drive_identity_missing' }
  );

export let driveEvents = triggerGroup(spec, {
  key: 'drive_events',
  name: 'OneDrive Item Changes',
  description: 'Check the connected account’s default OneDrive for file and folder changes.',
  eventSchema: driveItemEventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      try {
        let client = new Client({ token: ctx.auth.token });
        let driveId = await getDriveId(client);
        let saved =
          ctx.input.state == null
            ? undefined
            : parseWithServiceError(
                stateSchema,
                ctx.input.state,
                'Invalid OneDrive checkpoint.',
                {
                  reason: 'onedrive_delta_state_invalid'
                }
              );
        if (saved && saved.driveId !== driveId) {
          throw createApiServiceError(
            'The OneDrive checkpoint belongs to a different drive.',
            {
              reason: 'onedrive_delta_drive_mismatch'
            }
          );
        }

        let read = async (cursor?: string) => {
          let page = parseWithServiceError(
            pageSchema,
            await client.getDelta({ driveId, deltaLink: cursor }),
            'Microsoft Graph returned an invalid OneDrive delta page.',
            { reason: 'onedrive_delta_page_invalid' }
          );
          let next = page['@odata.nextLink'];
          let delta = page['@odata.deltaLink'];
          let continuation = next ?? delta;
          if (!continuation || (next && delta)) {
            throw createApiServiceError(
              'Microsoft Graph did not return one OneDrive continuation.',
              {
                reason: 'onedrive_delta_page_invalid'
              }
            );
          }
          validateDriveDeltaLink(continuation, driveId);
          return { items: page.value, next, delta };
        };
        let baseline = async () => {
          let page = await read();
          if (!page.delta || page.items.length) {
            throw createApiServiceError(
              'Microsoft Graph did not return a fresh OneDrive checkpoint.',
              {
                reason: 'onedrive_delta_baseline_invalid'
              }
            );
          }
          return page.delta;
        };
        if (!saved) {
          let cursor = await baseline();
          return { events: [], updatedState: { driveId, cursor, windowId: hash(cursor) } };
        }

        let cursor = saved.cursor;
        let seen = new Set(saved.visited);
        seen.add(hash(validateDriveDeltaLink(cursor, driveId)));
        let latest = new Map<string, z.infer<typeof deltaItemSchema>>();
        let complete = false;
        for (let index = 0; index < pageBudget && !complete; index++) {
          let page: Awaited<ReturnType<typeof read>>;
          try {
            page = await read(cursor);
          } catch (error) {
            if (getUpstreamErrorStatus(error) !== 410) throw error;
            ctx.warn({
              reason: 'onedrive_delta_expired',
              message:
                'Microsoft Graph expired the OneDrive checkpoint. Starting from the current state; changes in the gap cannot be recovered.'
            });
            cursor = await baseline();
            complete = true;
            break;
          }

          for (let item of page.items) latest.set(item.id, item);
          if (page.next) {
            assertNewPageToken(seen, hash(validateDriveDeltaLink(page.next, driveId)), () =>
              createApiServiceError('Microsoft Graph repeated a OneDrive delta page.', {
                reason: 'onedrive_delta_page_repeated'
              })
            );
            cursor = page.next;
          } else if (page.delta) {
            complete = true;
            cursor = page.delta;
          }
        }

        let events: {
          payload: z.infer<typeof driveItemEventSchema>;
          idempotencyKey: string;
        }[] = [];
        for (let item of latest.values()) {
          if (item.root) continue;
          let type: z.infer<typeof driveItemEventSchema>['type'] = item.deleted
            ? 'drive_item.deleted'
            : 'drive_item.changed';
          let version = item.deleted
            ? saved.windowId
            : (item.eTag ?? item.lastModifiedDateTime ?? saved.windowId);
          let eventId = hash(JSON.stringify([type, driveId, item.id, version]));
          events.push({
            idempotencyKey: eventId,
            payload: {
              type,
              eventId,
              item: {
                driveId,
                itemId: item.id,
                kind: item.file ? 'file' : item.folder ? 'folder' : 'unknown',
                parentId: item.parentReference?.id ?? undefined,
                name: item.name ?? undefined,
                webUrl: item.webUrl ?? undefined,
                lastModifiedDateTime: item.lastModifiedDateTime ?? undefined,
                eTag: item.eTag ?? undefined,
                mimeType: item.file?.mimeType ?? undefined
              }
            }
          });
        }
        return {
          events,
          updatedState: {
            driveId,
            cursor,
            windowId: complete ? hash(cursor) : saved.windowId,
            visited: complete ? undefined : [...seen].slice(-cursorHistoryLimit)
          }
        };
      } catch (error) {
        throw buildApiServiceError(error, {
          providerLabel: 'Microsoft Graph',
          operation: 'check OneDrive item changes',
          reason: 'onedrive_delta_poll_failed'
        });
      }
    }
  })
  .routingMatchers(async ctx => [
    { driveId: await getDriveId(new Client({ token: ctx.auth.token })) }
  ])
  .build();

let trigger = (
  key: string,
  name: string,
  description: string,
  type: z.infer<typeof driveItemEventSchema>['type']
) =>
  SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(driveEvents)
    .input(driveItemEventSchema)
    .output(driveItemOutputSchema)
    .eventAttributes(['driveId', 'itemId', 'kind', 'parentId', 'mimeType'])
    .matches(payload => {
      let parsed = driveItemEventSchema.safeParse(payload);
      return parsed.success && parsed.data.type === type;
    })
    .map(async ({ input }) => ({ type, id: input.eventId, output: input.item }))
    .build();

export let driveItemChanged = trigger(
  'drive_item_changed',
  'OneDrive Item Added or Changed',
  'A file or folder was added or changed in the connected account’s default OneDrive.',
  'drive_item.changed'
);
export let driveItemDeleted = trigger(
  'drive_item_deleted',
  'OneDrive Item Removed',
  'A file or folder was reported removed from the connected account’s default OneDrive.',
  'drive_item.deleted'
);
