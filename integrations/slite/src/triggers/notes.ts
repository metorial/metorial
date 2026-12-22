import { assertNewPageToken, parseWithServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { malformed, resourceId } from '../lib/schemas';
import { spec } from '../spec';

const LOOKBACK = 60 * 60_000;
const output = z.object({
  noteId: resourceId,
  parentNoteId: resourceId.nullable(),
  title: z.string(),
  url: z.string(),
  createdAt: z.iso.datetime({ offset: true }),
  lastEditedAt: z.iso.datetime({ offset: true })
});
const eventId = (note: z.infer<typeof output>) =>
  JSON.stringify([note.noteId, note.lastEditedAt]);

export const noteEvents = triggerGroup(spec, {
  key: 'notes',
  name: 'Recent Note Edits',
  eventSchema: output
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      // List Notes has no stable time range or snapshot, so always start on
      // the first page. Never save a recency cursor across polls.
      const now = Date.now();
      const client = new Client(ctx.auth.token);
      const cursors = new Set<string>();
      const events = new Map<
        string,
        { payload: z.infer<typeof output>; idempotencyKey: string }
      >();
      let cursor: string | undefined;
      for (let page = 0; page < 4; page++) {
        const result = await client.listNotes({ orderBy: 'lastEditedAt_DESC', cursor });
        let lastEdited = Number.POSITIVE_INFINITY;
        // Validate order within a page; the same note can move while another
        // page is fetched, so inter-page order is not reliable.
        for (const note of result.notes) {
          const edited = Date.parse(note.lastEditedAt);
          if (!Number.isFinite(edited) || edited > lastEdited) throw malformed();
          lastEdited = edited;
          if (edited < now - LOOKBACK || edited > now) continue;
          const payload = parseWithServiceError(
            output,
            {
              noteId: note.id,
              parentNoteId: note.parentNoteId,
              title: note.title,
              url: note.url,
              createdAt: note.createdAt,
              lastEditedAt: note.lastEditedAt
            },
            'Slite returned an invalid note edit record.'
          );
          const id = eventId(payload);
          events.set(id, { payload, idempotencyKey: id });
        }
        if (!result.hasNextPage || lastEdited < now - LOOKBACK)
          return { events: [...events.values()] };
        const next = result.nextCursor;
        if (!next) throw malformed();
        assertNewPageToken(cursors, next, malformed);
        cursor = next;
      }
      ctx.warn('slite_note_edit_page_limit');
      return { events: [...events.values()] };
    }
  })
  .routingMatchers(async ctx => {
    const me = await new Client(ctx.auth.token).getMe();
    return [{ organizationDomain: me.organizationDomain, email: me.email }];
  })
  .build();

export const noteEdited = SlateTrigger.create(spec, {
  key: 'note_edited',
  name: 'Note Edited'
})
  .triggerGroup(noteEvents)
  .input(output)
  .output(output)
  .eventAttributes(['noteId', 'parentNoteId'])
  .matches(payload => output.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'note.edited', id: eventId(input), output: input }))
  .build();
