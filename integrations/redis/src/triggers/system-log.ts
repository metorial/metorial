import { createHash } from 'node:crypto';
import { SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { RedisCloudClient } from '../lib/client';
import { redisServiceError } from '../lib/errors';
import { spec } from '../spec';

const pageSize = 1000;
const pageBudget = 5;
const logId = z.number().int().nonnegative();
const outputSchema = z.object({
  logId,
  time: z.string().datetime(),
  originator: z.string().nullish(),
  apiKeyName: z.string().nullish(),
  resource: z.string().nullish(),
  category: z.string().min(1),
  description: z.string()
});
const logSchema = outputSchema.omit({ logId: true, category: true }).extend({
  id: logId,
  type: outputSchema.shape.category
});
const eventSchema = outputSchema.extend({ eventId: z.string() });
const pageSchema = z.object({ entries: z.array(logSchema).max(pageSize) });
const stateSchema = z.object({
  source: z.string(),
  completed: logId.nullable(),
  pending: z
    .object({
      head: logId,
      anchor: logId,
      offset: z.number().int().min(0).max(1_000_000)
    })
    .optional()
});
const sourceFor = (accountKey: string) =>
  createHash('sha256').update(accountKey).digest('hex');

export const systemLog = triggerGroup(spec, {
  key: 'system_log',
  name: 'Redis Cloud System Log',
  description: 'Watch recorded account activity in the Redis Cloud system log.',
  eventSchema
})
  .routingMatchers(async ({ auth }) => [{ account: sourceFor(auth.accountKey) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ({ auth, input }) => {
      const source = sourceFor(auth.accountKey);
      const saved = stateSchema.safeParse(input.state);
      if (input.state != null && (!saved.success || saved.data.source !== source)) {
        throw redisServiceError(
          'Invalid checkpoint for these Redis Cloud account credentials.'
        );
      }
      const client = new RedisCloudClient(auth);
      const read = async (offset: number) => {
        const page = pageSchema.safeParse(
          await client.getLogs({ offset, limit: pageSize }, true)
        );
        if (
          !page.success ||
          page.data.entries.some(
            ({ id }, index, all) => index > 0 && id >= (all[index - 1]?.id ?? -1)
          )
        ) {
          throw redisServiceError('Invalid or unordered Redis Cloud system log response.');
        }
        return page.data.entries;
      };
      if (!saved.success) {
        const page = await read(0);
        return { events: [], updatedState: { source, completed: page[0]?.id ?? null } };
      }
      const { completed, pending } = saved.data;
      let head = pending?.head;
      let anchor = pending?.anchor;
      let offset = pending?.offset ?? 0;
      if (
        head != null &&
        anchor != null &&
        (anchor > head || (completed != null && anchor <= completed))
      ) {
        throw redisServiceError('Invalid Redis Cloud system log continuation.');
      }
      const events: Array<{ payload: z.infer<typeof eventSchema>; idempotencyKey: string }> =
        [];
      for (let page = 0; page < pageBudget; page++) {
        const entries = await read(offset);
        const index = anchor == null ? -1 : entries.findIndex(entry => entry.id === anchor);
        if (anchor != null && index < 0) {
          if (offset > 0 && (!entries[0] || entries[0].id < anchor)) {
            // The hint overshot because offsets shifted. Only exact ID overlap
            // may advance the continuation; restart the search at the head.
            offset = 0;
            continue;
          }
          const last = entries.at(-1);
          if (!last || last.id < anchor || entries.length < pageSize) {
            throw redisServiceError(
              'Redis Cloud no longer returns the saved system log entry.'
            );
          }
          offset += pageSize - 3;
          continue;
        }
        head ??= entries[0]?.id;
        for (const { id, type, ...entry } of entries.slice(index + 1)) {
          if (id === completed) {
            return { events, updatedState: { source, completed: head ?? completed } };
          }
          if (completed != null && id < completed) {
            throw redisServiceError(
              'Redis Cloud no longer returns the saved system log checkpoint.'
            );
          }
          const eventId = `${source}:${id}`;
          events.push({
            idempotencyKey: eventId,
            payload: { ...entry, logId: id, category: type, eventId }
          });
          anchor = id;
        }
        if (entries.length < pageSize) {
          if (completed != null) {
            throw redisServiceError(
              'Redis Cloud no longer returns the saved system log checkpoint.'
            );
          }
          return { events, updatedState: { source, completed: head ?? null } };
        }
        // Offset positions are mutable and only used as overlapping search hints.
        offset += pageSize - 3;
      }
      if (head == null || anchor == null || offset > 1_000_000) {
        throw redisServiceError('Redis Cloud system log exceeded the bounded search range.');
      }
      return {
        events,
        updatedState: { source, completed, pending: { head, anchor, offset } }
      };
    }
  })
  .build();

export const systemLogEntryRecorded = SlateTrigger.create(spec, {
  key: 'system_log_entry_recorded',
  name: 'System Log Entry Recorded',
  description: 'Fires for a new entry in the account-wide Redis Cloud system log.'
})
  .triggerGroup(systemLog)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['logId', 'category', 'resource'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { eventId, ...output } }) => ({
    type: 'system_log.entry_recorded',
    id: eventId,
    output
  }))
  .build();
