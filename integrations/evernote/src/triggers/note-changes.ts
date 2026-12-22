import { parseWithServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { evernoteServiceError } from '../lib/errors';
import { spec } from '../spec';

let id = z.string().min(1);
let sequence = z.number().int().min(0).max(2_147_483_647);
let time = z.number().int().nonnegative();
let syncState = z.object({
  currentTime: time.positive(),
  fullSyncBefore: time,
  updateCount: sequence
});
let checkpoint = z.object({
  accountId: id,
  usn: sequence,
  lastSynchronized: time.positive()
});
let chunkSchema = z.object({
  chunkHighUSN: sequence.optional(),
  updateCount: sequence,
  notes: z.array(
    z.object({
      noteGuid: id,
      notebookGuid: id,
      updateSequenceNum: sequence.positive(),
      updated: time.optional(),
      title: z.string().optional(),
      active: z.boolean()
    })
  )
});
let output = z.object({
  noteId: id,
  notebookId: id,
  updateSequenceNumber: sequence,
  updatedAtMs: time.nullable(),
  title: z.string().nullable(),
  active: z.boolean()
});
let eventSchema = output.extend({ accountId: id });
let eventId = (event: z.infer<typeof eventSchema>) =>
  JSON.stringify([event.accountId, event.noteId, event.updateSequenceNumber]);

let connect = async (auth: { token: string; noteStoreUrl: string }) => {
  let url = parseWithServiceError(
    z.string().regex(/^https:\/\/(?:www|sandbox)\.evernote\.com\/shard\/s\d+\/notestore$/),
    auth.noteStoreUrl,
    'Use the Evernote NoteStore URL for your personal account.'
  );
  let client = new Client({ token: auth.token, noteStoreUrl: url });
  let origin = new URL(url).origin;
  let user = parseWithServiceError(
    z.object({ userId: z.number().int().positive() }),
    await client.getUser(origin),
    'Invalid Evernote user.'
  );
  return { client, accountId: `${origin}:${user.userId}` };
};

export let noteChanges = triggerGroup(spec, {
  key: 'note_changes',
  name: 'Note Changes',
  description:
    'Watch current note versions returned by the personal Evernote synchronization feed.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let { client, accountId } = await connect(ctx.auth);
      let state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'Invalid Evernote note checkpoint.'
            );
      if (state && state.accountId !== accountId) {
        throw evernoteServiceError('The Evernote checkpoint belongs to a different account.');
      }

      let sync = parseWithServiceError(
        syncState,
        await client.getSyncState(),
        'Invalid Evernote sync state.'
      );
      const expired =
        !!state &&
        (sync.updateCount < state.usn || sync.fullSyncBefore > state.lastSynchronized);
      if (expired) {
        ctx.warn('evernote_note_checkpoint_expired');
      }
      if (!state || expired) {
        return {
          events: [],
          updatedState: {
            accountId,
            usn: sync.updateCount,
            lastSynchronized: sync.currentTime
          }
        };
      }
      let { usn, lastSynchronized } = state;
      let events = new Map<
        string,
        { payload: z.infer<typeof eventSchema>; idempotencyKey: string }
      >();
      for (let count = 0; count < 4 && usn < sync.updateCount; count++) {
        // The account USN includes changes outside the note filter. With no
        // matching objects, the documented chunkHighUSN is absent.
        let chunk = parseWithServiceError(
          chunkSchema,
          await client.getNoteSyncChunk(usn, 100),
          'Invalid Evernote note sync chunk.'
        );
        let nextUsn = chunk.chunkHighUSN ?? chunk.updateCount;
        if (
          nextUsn <= usn ||
          nextUsn > chunk.updateCount ||
          (chunk.chunkHighUSN === undefined && chunk.notes.length > 0) ||
          (chunk.chunkHighUSN === undefined && nextUsn < sync.updateCount)
        ) {
          throw evernoteServiceError('The Evernote note sync chunk did not advance.');
        }
        for (let note of chunk.notes) {
          if (note.updateSequenceNum <= usn || note.updateSequenceNum > nextUsn) {
            throw evernoteServiceError(
              'Evernote returned a note outside the synchronization chunk.'
            );
          }
          let payload = {
            accountId,
            noteId: note.noteGuid,
            notebookId: note.notebookGuid,
            updateSequenceNumber: note.updateSequenceNum,
            updatedAtMs: note.updated ?? null,
            title: note.title ?? null,
            active: note.active
          };
          let idempotencyKey = eventId(payload);
          events.set(idempotencyKey, { payload, idempotencyKey });
        }
        usn = nextUsn;
      }
      if (usn >= sync.updateCount) lastSynchronized = sync.currentTime;
      return {
        events: [...events.values()],
        updatedState: { accountId, usn, lastSynchronized }
      };
    }
  })
  .routingMatchers(async ctx => [{ accountId: (await connect(ctx.auth)).accountId }])
  .build();

export let noteChanged = SlateTrigger.create(spec, {
  key: 'note_changed',
  name: 'Note Changed'
})
  .triggerGroup(noteChanges)
  .input(eventSchema)
  .output(output)
  .eventAttributes(['noteId', 'notebookId', 'active'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ctx => {
    let { accountId: _, ...output } = ctx.input;
    return { type: 'note.changed', id: eventId(ctx.input), output };
  })
  .build();
