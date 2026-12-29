import { parseWithServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { boxServiceError } from '../lib/errors';
import { spec } from '../spec';

let id = z.string().min(1);
let position = z.string().regex(/^\d+$/);
let stateSchema = z.object({ accountId: id, position });
let pageSchema = z.object({
  next_stream_position: z.union([position, z.number().int().nonnegative().transform(String)]),
  entries: z.array(z.object({ event_type: id }).passthrough())
});
let kinds = z.enum(['ITEM_UPLOAD', 'ITEM_TRASH']);
let itemType = z.enum(['file', 'folder']);
// Box documents both a full file or folder and the compact event source shape.
// https://github.com/box/box-openapi/blob/main/openapi.json (EventSourceResource)
let eventSource = z.union([
  z.object({ id, type: itemType, name: z.string().optional() }),
  z
    .object({ item_id: id, item_type: itemType, item_name: z.string().optional() })
    .transform(item => ({ id: item.item_id, type: item.item_type, name: item.item_name }))
]);
let itemEvent = z.object({
  type: z.literal('event'),
  event_type: kinds,
  event_id: id,
  created_at: id,
  source: eventSource
});
let output = z.object({
  eventId: id,
  eventType: kinds,
  occurredAt: id,
  itemId: id,
  itemType: z.enum(['file', 'folder']),
  name: z.string().nullable()
});
let eventSchema = output.extend({ accountId: id });
let getAccountId = async (client: Client) =>
  parseWithServiceError(
    z.object({ id }),
    await client.getCurrentUser(['id']),
    'Invalid Box user.'
  ).id;
let eventId = (event: z.infer<typeof eventSchema>) =>
  JSON.stringify([event.accountId, event.eventId]);

export let itemEvents = triggerGroup(spec, {
  key: 'user_item_events',
  name: 'User Item Events',
  description: 'Watch uploads and trash events in the connected Box user’s activity feed.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let client = new Client(ctx.auth);
      let accountId = await getAccountId(client);
      let state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid Box event checkpoint.'
            );
      if (state && state.accountId !== accountId) {
        throw boxServiceError('The Box event checkpoint belongs to a different account.');
      }

      let cursor = state?.position ?? 'now';
      let visited = new Set([cursor]);
      let events = new Map<
        string,
        { payload: z.infer<typeof eventSchema>; idempotencyKey: string }
      >();
      for (let count = 0; count < 4; count++) {
        // Box can return fewer than limit even when more events are available.
        // Use the returned stream position, never event timestamps or number conversion.
        let page = parseWithServiceError(
          pageSchema,
          await client.getEvents({
            streamType: 'changes',
            streamPosition: cursor,
            limit: 100
          }),
          'Invalid Box event page.'
        );
        if (state == null && page.entries.length !== 0) {
          throw boxServiceError('Box returned historical events for the initial position.');
        }
        if (
          visited.has(page.next_stream_position) &&
          (page.entries.length > 0 || page.next_stream_position !== cursor)
        ) {
          throw boxServiceError('The Box event stream position did not advance.');
        }
        for (let entry of page.entries) {
          if (!kinds.safeParse(entry.event_type).success) continue;
          // Bookmarks share these event types but are not files or folders.
          let source = entry.source as { type?: unknown } | null | undefined;
          if (source == null || source.type === 'web_link') continue;
          let event = parseWithServiceError(itemEvent, entry, 'Invalid Box item event.');
          let payload = {
            accountId,
            eventId: event.event_id,
            eventType: event.event_type,
            occurredAt: event.created_at,
            itemId: event.source.id,
            itemType: event.source.type,
            name: event.source.name ?? null
          };
          let idempotencyKey = eventId(payload);
          events.set(idempotencyKey, { payload, idempotencyKey });
        }
        cursor = page.next_stream_position;
        visited.add(cursor);
        if (page.entries.length === 0) break;
      }
      return { events: [...events.values()], updatedState: { accountId, position: cursor } };
    }
  })
  .routingMatchers(async ctx => [{ accountId: await getAccountId(new Client(ctx.auth)) }])
  .build();

let itemTrigger = (key: string, name: string, kind: z.infer<typeof kinds>, type: string) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(itemEvents)
    .input(eventSchema)
    .output(output)
    .eventAttributes(['itemId', 'itemType'])
    .matches(value => eventSchema.safeParse(value).data?.eventType === kind)
    .map(async ctx => {
      let { accountId: _, ...output } = ctx.input;
      return { type, id: eventId(ctx.input), output };
    })
    .build();

export let itemUploaded = itemTrigger(
  'item_uploaded',
  'Item Uploaded',
  'ITEM_UPLOAD',
  'item.uploaded'
);
export let itemTrashed = itemTrigger(
  'item_trashed',
  'Item Trashed',
  'ITEM_TRASH',
  'item.trashed'
);
