import { anyOf, createApiServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { EgnyteClient } from '../lib/client';
import { domainName } from '../lib/contracts';
import { spec } from '../spec';

const cursorId = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const eventId = cursorId.refine(id => id > 0);
const text = z.string().min(1);
const action = z.enum(['create', 'delete', 'move', 'rename', 'copy', 'restore']);
const eventSchema = z.object({
  domain: text,
  id: eventId,
  timestamp: z.string().datetime({ offset: true }),
  actor: cursorId,
  type: z.literal('file_system'),
  action,
  data: z.object({
    is_folder: z.boolean(),
    target_path: text.nullish(),
    source_path: text.nullish(),
    target_id: text.nullish(),
    source_id: text.nullish(),
    target_group_id: text.nullish(),
    source_group_id: text.nullish(),
    folder_id: text.nullish()
  })
});
const cursorSchema = z.object({ latest_event_id: cursorId, oldest_event_id: cursorId });
const pageSchema = z.object({
  latest_id: cursorId,
  count: z.number().int().min(1).max(100),
  events: z.array(z.object({ id: eventId, type: text, action: text }).passthrough()).max(100)
});
const stateSchema = z.object({ domain: text, cursor: cursorId });
const eventKey = (event: z.infer<typeof eventSchema>) => `${event.domain}:${event.id}`;

export const filesystemEvents = triggerGroup(spec, {
  key: 'filesystem_events',
  name: 'File and Folder Events',
  eventSchema
})
  .routingMatchers(async ctx => [{ domain: domainName(ctx.auth.domain) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const domain = domainName(ctx.auth.domain);
      const client = new EgnyteClient(ctx.auth);
      const current = cursorSchema.safeParse(await client.getEventCursor());
      if (!current.success || current.data.oldest_event_id > current.data.latest_event_id)
        throw createApiServiceError('Egnyte returned an invalid event stream cursor.');
      if (ctx.input.state == null)
        return { events: [], updatedState: { domain, cursor: current.data.latest_event_id } };
      const saved = stateSchema.safeParse(ctx.input.state);
      if (!saved.success || saved.data.domain !== domain)
        throw createApiServiceError('The event checkpoint does not match this Egnyte domain.');
      let cursor = saved.data.cursor;
      if (cursor < current.data.oldest_event_id && cursor !== current.data.oldest_event_id - 1)
        throw createApiServiceError(
          'The Egnyte event checkpoint is outside provider retention. Re-enable the trigger to start at the current cursor.'
        );
      if (cursor > current.data.latest_event_id)
        throw createApiServiceError('The Egnyte event stream is behind its saved checkpoint.');
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      // Commit at most ten ordered provider pages with their events; the next poll resumes exactly there.
      for (let page = 0; page < 10 && cursor < current.data.latest_event_id; page++) {
        let raw: unknown;
        try {
          raw = await client.listFilesystemEvents(cursor);
        } catch (error) {
          // Keep the pages already read (e.g. on a rate limit); the next poll resumes there.
          if (page === 0) throw error;
          break;
        }
        if (raw === null) {
          // Egnyte's 204 means no matching events after this cursor for this token.
          // Only advance to the high-water observed before making the list request.
          cursor = current.data.latest_event_id;
          break;
        }
        const parsed = pageSchema.safeParse(raw);
        if (
          !parsed.success ||
          parsed.data.count !== parsed.data.events.length ||
          parsed.data.latest_id < Math.max(...parsed.data.events.map(event => event.id)) ||
          parsed.data.events.some(event => event.id <= cursor) ||
          new Set(parsed.data.events.map(event => event.id)).size !== parsed.data.count
        )
          throw createApiServiceError(
            'Egnyte returned an invalid or non-advancing event page.'
          );
        for (const row of parsed.data.events.sort((a, b) => a.id - b.id)) {
          if (row.type !== 'file_system' || !action.safeParse(row.action).success) continue;
          const event = eventSchema.safeParse({ ...row, domain });
          if (!event.success || !(event.data.data.target_path || event.data.data.source_path))
            throw createApiServiceError('Egnyte returned an invalid filesystem event.');
          events.push({ payload: event.data, idempotencyKey: eventKey(event.data) });
        }
        cursor = Math.max(...parsed.data.events.map(event => event.id));
      }
      return { events, updatedState: { domain, cursor } };
    }
  })
  .build();

const output = z.object({
  domain: text,
  eventId,
  timestamp: z.string(),
  actorId: cursorId,
  isFolder: z.boolean(),
  path: text,
  sourcePath: text.nullish(),
  itemId: text.nullish(),
  versionId: text.nullish()
});

const itemTrigger = (kind: z.infer<typeof action>, key: string, name: string) =>
  SlateTrigger.create(spec, { key, name })
    .scopes(anyOf('Egnyte.filesystem'))
    .triggerGroup(filesystemEvents)
    .input(eventSchema)
    .output(output)
    .eventAttributes(['itemId', 'isFolder'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return (
        event.success &&
        (event.data.action === 'rename' ? 'move' : event.data.action) === kind &&
        Boolean(event.data.data.target_path || event.data.data.source_path)
      );
    })
    .map(async ({ input }) => {
      const data = input.data;
      const path = data.target_path ?? data.source_path;
      if (!path) throw createApiServiceError('The Egnyte event has no affected path.');
      return {
        type: `filesystem.${kind}`,
        id: eventKey(input),
        output: {
          domain: input.domain,
          eventId: input.id,
          timestamp: input.timestamp,
          actorId: input.actor,
          isFolder: data.is_folder,
          path,
          sourcePath: data.source_path,
          itemId: data.target_group_id ?? data.source_group_id ?? data.folder_id,
          versionId: data.target_id ?? data.source_id
        }
      };
    })
    .build();

export const filesystemTriggers = [
  itemTrigger('create', 'item_created', 'File or Folder Created'),
  itemTrigger('delete', 'item_deleted', 'File or Folder Deleted'),
  itemTrigger('move', 'item_moved', 'File or Folder Moved or Renamed'),
  itemTrigger('copy', 'item_copied', 'File or Folder Copied'),
  itemTrigger('restore', 'item_restored', 'File or Folder Restored')
];
