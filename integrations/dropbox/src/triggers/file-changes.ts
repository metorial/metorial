import { parseWithServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { DropboxClient } from '../lib/client';
import { dropboxServiceError } from '../lib/errors';
import { spec } from '../spec';

let cursorSchema = z.string().min(1);
let identity = z.object({ account_id: z.string().startsWith('dbid:') });
let stateSchema = z.object({ accountId: z.string(), cursor: cursorSchema });
let file = z.object({
  '.tag': z.literal('file'),
  id: z.string().min(1),
  rev: z.string().min(1),
  name: z.string(),
  // Both are nullable for unmounted entries (dropbox-api-spec files.stone, Metadata).
  path_lower: z.string().nullish(),
  path_display: z.string().nullish(),
  server_modified: z.string().min(1)
});
let pageSchema = z.object({
  cursor: cursorSchema,
  has_more: z.boolean(),
  entries: z.array(z.object({ '.tag': z.string() }).passthrough())
});
let output = z.object({
  accountId: z.string(),
  fileId: z.string(),
  revision: z.string(),
  name: z.string(),
  path: z.string().nullable(),
  pathLower: z.string().nullable(),
  serverModified: z.string()
});

let getAccountId = async (client: DropboxClient) =>
  parseWithServiceError(identity, await client.getCurrentAccount(), 'Invalid Dropbox account.')
    .account_id;

let eventId = (event: z.infer<typeof output>) =>
  JSON.stringify([event.accountId, event.fileId, event.revision, event.pathLower, event.path]);

export let fileChanges = triggerGroup(spec, {
  key: 'file_changes',
  name: 'File Changes',
  description:
    'Watch file updates reported by Dropbox within the connected app’s accessible root.',
  eventSchema: output
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let client = new DropboxClient(ctx.auth.token);
      let accountId = await getAccountId(client);
      let startOver = async () => {
        let { cursor } = parseWithServiceError(
          pageSchema.pick({ cursor: true }),
          await client.listFolderGetLatestCursor('', true, 100),
          'Invalid Dropbox starting cursor.'
        );
        return { events: [], updatedState: { accountId, cursor } };
      };
      if (ctx.input.state == null) return await startOver();

      let state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'Invalid Dropbox checkpoint.'
      );
      if (state.accountId !== accountId) {
        throw dropboxServiceError('The Dropbox checkpoint belongs to a different account.');
      }
      let cursor = state.cursor;
      let visited = new Set([cursor]);
      let events = new Map<
        string,
        { payload: z.infer<typeof output>; idempotencyKey: string }
      >();

      // Dropbox API specification: files/list_folder/continue uses the previous
      // cursor for subsequent pages and later changes. A `reset` error invalidates it.
      for (let count = 0; count < 4; count++) {
        let response: unknown;
        try {
          response = await client.listFolderContinue(cursor);
        } catch (error) {
          if (!(error instanceof Error) || !/\breset\//.test(error.message)) throw error;
          ctx.warn('dropbox_cursor_reset');
          return { ...(await startOver()), events: [...events.values()] };
        }
        let page = parseWithServiceError(pageSchema, response, 'Invalid Dropbox change page.');
        if (
          visited.has(page.cursor) &&
          (page.has_more || page.entries.length > 0 || page.cursor !== cursor)
        ) {
          throw dropboxServiceError('The Dropbox change cursor did not advance.');
        }
        for (let entry of page.entries) {
          if (entry['.tag'] !== 'file') continue;
          let metadata = parseWithServiceError(file, entry, 'Invalid Dropbox file metadata.');
          let payload = {
            accountId,
            fileId: metadata.id,
            revision: metadata.rev,
            name: metadata.name,
            path: metadata.path_display ?? metadata.path_lower ?? null,
            pathLower: metadata.path_lower ?? null,
            serverModified: metadata.server_modified
          };
          let idempotencyKey = eventId(payload);
          events.set(idempotencyKey, { payload, idempotencyKey });
        }
        cursor = page.cursor;
        visited.add(cursor);
        if (!page.has_more) break;
      }
      return { events: [...events.values()], updatedState: { accountId, cursor } };
    }
  })
  .routingMatchers(async ctx => [
    { accountId: await getAccountId(new DropboxClient(ctx.auth.token)) }
  ])
  .build();

export let fileChanged = SlateTrigger.create(spec, {
  key: 'file_changed',
  name: 'File Changed'
})
  .triggerGroup(fileChanges)
  .input(output)
  .output(output)
  .eventAttributes(['fileId'])
  .matches(value => output.safeParse(value).success)
  .map(async ctx => ({ type: 'file.changed', id: eventId(ctx.input), output: ctx.input }))
  .build();
