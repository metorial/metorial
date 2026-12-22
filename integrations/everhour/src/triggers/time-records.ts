import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { EverhourClient } from '../lib/client';
import { spec } from '../spec';

const day = 86_400_000;
const pageSize = 100;
const pageLimit = 10;
const numericId = z.int().positive();
const date = z.iso.date();
const user = z.object({ id: numericId });
const record = z.object({
  id: numericId,
  user: numericId,
  date,
  time: z.int().nonnegative(),
  comment: z.string().nullish(),
  task: z.object({ id: z.string().min(1) }).nullish(),
  project: z.string().nullish(),
  isLocked: z.boolean().nullish(),
  isInvoiced: z.boolean().nullish()
});
const outputSchema = z.object({
  recordId: numericId,
  userId: numericId,
  date,
  durationSeconds: z.int().nonnegative(),
  comment: z.string().nullable(),
  taskId: z.string().nullable(),
  projectId: z.string().nullable(),
  isLocked: z.boolean().nullable(),
  isInvoiced: z.boolean().nullable()
});
const eventSchema = outputSchema.extend({ revisionId: z.string().min(1).max(128) });
const stateSchema = z.object({
  userId: numericId,
  sequence: z.int().nonnegative(),
  revisions: z.record(z.string().regex(/^[1-9]\d*$/), z.string().regex(/^[a-f0-9]{64}$/))
});
const getUserId = async (client: EverhourClient) =>
  parseWithServiceError(
    user,
    await client.getCurrentUser(),
    'Everhour returned an invalid user.'
  ).id;
const utcDate = (time: number) => new Date(time).toISOString().slice(0, 10);

export const timeRecordChanges = triggerGroup(spec, {
  key: 'time_record_changes',
  name: 'Time Record Changes',
  description: 'Watch recent time record changes for the connected Everhour user.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const client = new EverhourClient(ctx.auth.token);
      const userId = await getUserId(client);
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid Everhour poll state.'
            );
      if (state && state.userId !== userId)
        throw createApiServiceError(
          'The Everhour poll checkpoint belongs to a different user.'
        );

      const now = Date.now();
      const from = utcDate(now - 6 * day);
      const to = utcDate(now + day);
      const sequence = (state?.sequence ?? 0) + 1;
      const revisions = new Map<string, string>();
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      for (let page = 1; page <= pageLimit; page++) {
        const rows = parseWithServiceError(
          z.array(record).max(pageSize),
          await client.listUserTime(userId, { from, to, page, limit: pageSize }),
          'Everhour returned invalid time records.'
        );
        for (const row of rows) {
          if (
            row.user !== userId ||
            row.date < from ||
            row.date > to ||
            revisions.has(String(row.id))
          )
            throw createApiServiceError('Everhour returned an inconsistent time record page.');
          const output = {
            recordId: row.id,
            userId,
            date: row.date,
            durationSeconds: row.time,
            comment: row.comment ?? null,
            taskId: row.task?.id ?? null,
            projectId: row.project ?? null,
            isLocked: row.isLocked ?? null,
            isInvoiced: row.isInvoiced ?? null
          };
          const key = String(row.id);
          const fingerprint = createHash('sha256')
            .update(JSON.stringify(output))
            .digest('hex');
          revisions.set(key, fingerprint);
          if (!state || state.revisions[key] === fingerprint) continue;
          // A sequence derived from the last committed poll is stable on retry and
          // distinguishes separate edits that return an entry to an earlier value.
          const revisionId = `${userId}:${key}:${sequence}:${fingerprint}`;
          events.push({ payload: { ...output, revisionId }, idempotencyKey: revisionId });
        }
        if (rows.length < pageSize)
          return {
            events,
            updatedState: { userId, sequence, revisions: Object.fromEntries(revisions) }
          };
      }
      throw createApiServiceError(
        'The Everhour time record window reached 1,000 records; no progress was saved.'
      );
    }
  })
  .routingMatchers(async ctx => [
    { userId: await getUserId(new EverhourClient(ctx.auth.token)) }
  ])
  .build();

export const timeRecordChanged = SlateTrigger.create(spec, {
  key: 'time_record_changed',
  name: 'Time Record Changed',
  description:
    'A new or revised recent time record was observed for the connected Everhour user.'
})
  .triggerGroup(timeRecordChanges)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['recordId', 'userId', 'taskId', 'projectId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { revisionId, ...output } }) => ({
    type: 'time_record.changed',
    id: revisionId,
    output
  }))
  .build();
