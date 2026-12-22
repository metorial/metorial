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

const DAY = 86_400_000;
const MAX_ENTRIES = 2_000;
const id = z.union([z.int().nonnegative(), z.string().regex(/^\d+$/)]);
const entry = z.object({
  id,
  date: z.iso.date(),
  last_modify: z.string().max(64).nullish(),
  duration: z
    .union([z.number(), z.string().regex(/^\d+$/).transform(Number)])
    .pipe(z.int().nonnegative()),
  billable: z.boolean(),
  start_time: z.string().nullish(),
  end_time: z.string().nullish(),
  description: z.string().nullish(),
  user: z.object({ id }).nullish(),
  task: z.object({ id, name: z.string().nullish() }).nullish()
});
const output = z.object({
  entryId: z.string(),
  userId: z.string(),
  taskId: z.string().nullable(),
  taskName: z.string().nullable(),
  date: z.iso.date(),
  lastModified: z.string().min(1).nullable(),
  durationSeconds: z.number(),
  billable: z.boolean()
});
const eventSchema = output.extend({ revision: z.string().min(1) });
type TimeEntryEvent = z.infer<typeof eventSchema>;
const state = z.object({
  userId: z.string(),
  revisions: z.array(z.tuple([z.string(), z.string()])).max(MAX_ENTRIES)
});
const utcDate = (time: number) => new Date(time).toISOString().slice(0, 10);
const eventId = (value: TimeEntryEvent) => JSON.stringify([value.entryId, value.revision]);
const snapshotRevision = (row: z.infer<typeof entry>, taskId: string | null) => {
  // Use entry fields only; associated display names can change independently.
  const fields = [
    row.date,
    row.start_time || null,
    row.end_time || null,
    row.duration,
    row.billable,
    taskId,
    row.description || null
  ];
  return `snapshot:${createHash('sha256').update(JSON.stringify(fields)).digest('hex')}`;
};
const getOwner = async (client: Client) =>
  String(
    parseWithServiceError(
      id,
      (await client.getCurrentUser()).user_id,
      'Invalid TimeCamp user ID.'
    )
  );

export const timeEntryEvents = triggerGroup(spec, {
  key: 'time_entries',
  name: 'Time Entries',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const previous =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              state,
              ctx.input.state,
              'Invalid saved TimeCamp polling state.'
            );
      const client = new Client(ctx.auth);
      const now = Date.now();
      const userId = await getOwner(client);
      const from = utcDate(now - DAY);
      const to = utcDate(now + DAY);
      const rows = await client.getTimeEntries({ from, to, userIds: userId });
      if (rows.length > MAX_ENTRIES) {
        throw createApiServiceError(
          'TimeCamp returned too many entries for this polling window.'
        );
      }
      const entries = parseWithServiceError(
        z.array(entry),
        rows,
        'TimeCamp returned an invalid time entry.'
      );
      // The date filter is for work dates, not modification time. Compare
      // whole snapshots without assigning an undocumented timezone to last_modify.
      const prior = new Map(previous?.userId === userId ? previous.revisions : []);
      const revisions = new Map<string, string>();
      const events: { payload: TimeEntryEvent; idempotencyKey: string }[] = [];
      for (const row of entries) {
        if (row.user && String(row.user.id) !== userId) {
          throw createApiServiceError('TimeCamp returned an entry for a different user.');
        }
        if (row.date < from || row.date > to) continue;
        const entryId = String(row.id);
        const taskId = row.task ? String(row.task.id) : null;
        const lastModified = row.last_modify || null;
        const revision = lastModified ?? snapshotRevision(row, taskId);
        if (revisions.has(entryId)) {
          if (revisions.get(entryId) !== revision) {
            throw createApiServiceError('TimeCamp returned conflicting time entry revisions.');
          }
          continue;
        }
        revisions.set(entryId, revision);
        if (previous?.userId !== userId || prior.get(entryId) === revision) continue;
        const payload = {
          entryId,
          userId,
          taskId,
          taskName: row.task?.name ?? null,
          date: row.date,
          lastModified,
          durationSeconds: row.duration,
          billable: row.billable,
          revision
        };
        events.push({ payload, idempotencyKey: eventId(payload) });
      }
      return { events, updatedState: { userId, revisions: [...revisions] } };
    }
  })
  .routingMatchers(async ctx => [{ userId: await getOwner(new Client(ctx.auth)) }])
  .build();

export const timeEntryChanged = SlateTrigger.create(spec, {
  key: 'time_entry_changed',
  name: 'Time Entry Changed',
  description: 'A new or revised time entry was observed in your recent TimeCamp entries.'
})
  .triggerGroup(timeEntryEvents)
  .input(eventSchema)
  .output(output)
  .eventAttributes(['entryId', 'userId', 'taskId', 'billable'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => {
    const { revision: _revision, ...record } = input;
    return { type: 'time_entry.changed', id: eventId(input), output: record };
  })
  .build();
