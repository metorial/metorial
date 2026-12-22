import {
  assertNewPageToken,
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { MemClient } from '../lib/client';
import { spec } from '../spec';

const DAY = 86_400_000;
const time = z.number().int().min(0).max(8_640_000_000_000_000);
const checkpoint = z.object({
  from: time,
  pending: z
    .object({ until: time, cursors: z.array(z.string().min(1)).min(1).max(1000) })
    .optional()
});
const output = z.object({
  noteId: z.uuid(),
  title: z.string(),
  collectionIds: z.array(z.uuid()),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true })
});
const eventId = (note: z.infer<typeof output>) =>
  JSON.stringify([note.noteId, note.updatedAt]);
const invalidWindow = () =>
  createApiServiceError('Mem returned invalid or repeating note change pagination.', {
    reason: 'mem_note_change_pagination'
  });

export const noteEvents = triggerGroup(spec, {
  key: 'notes',
  name: 'Note Changes',
  eventSchema: output
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      if (ctx.input.state === null) return { events: [], updatedState: { from: Date.now() } };
      const { from, pending } = parseWithServiceError(
        checkpoint,
        ctx.input.state,
        'The Mem note change checkpoint is invalid.'
      );
      if (pending && pending.until <= from) throw invalidWindow();
      const until = pending?.until ?? Math.min(Date.now() - 120_000, from + DAY);
      if (until <= from) return { events: [] };
      const client = new MemClient(ctx.auth);
      const cursors = new Set(pending?.cursors);
      let cursor = pending?.cursors.at(-1);
      const events = new Map<
        string,
        { payload: z.infer<typeof output>; idempotencyKey: string }
      >();
      for (let page = 0; page < 4; page++) {
        const result = await client.listNoteChanges(
          new Date(from).toISOString(),
          new Date(until).toISOString(),
          cursor
        );
        for (const note of result.results) {
          const updated = Date.parse(note.updated_at);
          if (!Number.isFinite(updated) || updated < from || updated > until)
            throw invalidWindow();
          // Both provider bounds are inclusive. Count the upper boundary
          // in the following window instead.
          if (updated === until) continue;
          const payload = {
            noteId: note.id,
            title: note.title,
            collectionIds: note.collection_ids,
            createdAt: note.created_at,
            updatedAt: note.updated_at
          };
          const id = eventId(payload);
          events.set(id, { payload, idempotencyKey: id });
        }
        cursor = result.next_page ?? undefined;
        if (!cursor) return { events: [...events.values()], updatedState: { from: until } };
        assertNewPageToken(cursors, cursor, invalidWindow);
        if (cursors.size > 1000) throw invalidWindow();
      }
      return {
        events: [...events.values()],
        updatedState: { from, pending: { until, cursors: [...cursors] } }
      };
    }
  })
  .routingMatchers(async () => []) // Poll results belong to the authenticated connection.
  .build();

export const noteChanged = SlateTrigger.create(spec, {
  key: 'note_changed',
  name: 'Note Changed'
})
  .triggerGroup(noteEvents)
  .input(output)
  .output(output)
  .eventAttributes(['noteId', 'collectionIds'])
  .matches(payload => output.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'note.changed', id: eventId(input), output: input }))
  .build();
