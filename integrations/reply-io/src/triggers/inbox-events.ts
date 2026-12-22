import {
  createApiServiceError,
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const id = z.int().positive();
const ownerSchema = z.object({ userId: id, teamId: id.nullable() });
const overlap = 1_800_000;
const maximumRequests = 60;
const maximumSeen = 10_000;
const timestamp = z.int().nonnegative();
const scanSchema = z.object({
  end: timestamp,
  threadOffset: z.int().nonnegative(),
  previousThreadId: id.nullable(),
  message: z.object({ threadId: id, offset: z.int().nonnegative() }).nullable()
});
type Scan = z.infer<typeof scanSchema>;
const beginScan = (end: number): Scan => ({
  end,
  threadOffset: 0,
  previousThreadId: null,
  message: null
});
const stateSchema = ownerSchema.extend({
  activatedAt: timestamp,
  through: timestamp,
  seen: z.array(seenEntrySchema).max(maximumSeen),
  scan: scanSchema.nullish()
});
const eventSchema = ownerSchema.extend({
  kind: z.literal('inbound_email'),
  threadId: id,
  messageId: z.string().min(1),
  receivedAt: z.iso.datetime({ offset: true }),
  contactId: id.nullable(),
  sequenceId: id.nullable(),
  from: z.string().nullable(),
  to: z.array(z.string()),
  subject: z.string().nullable()
});
type InboxEvent = z.infer<typeof eventSchema>;
const eventId = (event: InboxEvent) =>
  JSON.stringify([event.teamId, event.userId, event.threadId, event.messageId]);
const owner = async (client: Client) => {
  const { userId, teamId } = await client.getCurrentUser();
  return { userId, teamId: teamId ?? null };
};
const incomplete = () =>
  createApiServiceError(
    'Reply inbox pagination returned an inconsistent page. The checkpoint was not advanced.'
  );

export const inboxEvents = triggerGroup(spec, {
  key: 'inbox_events',
  name: 'Inbox Events',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const client = new Client(ctx.auth);
      const current = await owner(client);
      const now = Date.now();
      if (ctx.input.state == null) {
        await client.listInboundEmailThreads(current.userId, new Date(now).toISOString(), 0);
        return {
          events: [],
          updatedState: { ...current, activatedAt: now, through: now, seen: [] }
        };
      }
      const state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'Invalid Reply inbox checkpoint.'
      );
      if (
        state.userId !== current.userId ||
        state.teamId !== current.teamId ||
        state.through < state.activatedAt ||
        state.through > now ||
        (state.scan &&
          (state.scan.end <= state.through ||
            state.scan.end > now ||
            (state.scan.threadOffset === 0) !== (state.scan.previousThreadId === null)))
      )
        throw createApiServiceError(
          'The inbox checkpoint is invalid or belongs to a different Reply user.'
        );
      if (state.through === now) return { events: [] };
      const scan = state.scan ?? beginScan(now);
      const start = Math.max(state.activatedAt, state.through - overlap);
      const from = new Date(start).toISOString();
      const to = new Date(scan.end).toISOString();
      const seen = new Map(state.seen.map(entry => [entry.key, entry]));
      const events: { payload: InboxEvent; idempotencyKey: string }[] = [];
      const threadIds = new Set<number>(
        scan.previousThreadId === null ? [] : [scan.previousThreadId]
      );
      let requests = 0;
      let ignoredUnidentifiable = 0;
      const finish = (continuation: Scan | null) => {
        if (ignoredUnidentifiable) ctx.warn('replyio_inbox_message_unidentifiable');
        const through = continuation ? state.through : scan.end;
        return {
          events,
          updatedState: {
            ...state,
            through,
            scan: continuation,
            seen: pruneSeenEntries(seen.values(), {
              cutoff: through - overlap,
              maxEntries: maximumSeen
            })
          }
        };
      };
      const restart = () => {
        ctx.warn('replyio_inbox_thread_pagination_shifted');
        return finish(beginScan(scan.end));
      };
      while (true) {
        if (requests === maximumRequests) return finish(scan);
        requests++;
        // The list is mutable even with a fixed lastActivityDate filter. Re-read the
        // preceding thread before trusting a nonzero offset.
        const anchored = scan.previousThreadId !== null;
        const page = await client.listInboundEmailThreads(
          current.userId,
          from,
          scan.threadOffset - Number(anchored),
          to
        );
        if (anchored && page.items[0]?.id !== scan.previousThreadId) return restart();
        const threads = anchored ? page.items.slice(1) : page.items;
        if (scan.message && threads[0]?.id !== scan.message.threadId) return restart();
        if (page.hasMore && !threads.length) throw incomplete();
        for (const thread of threads) {
          if (threadIds.has(thread.id)) throw incomplete();
          threadIds.add(thread.id);
          scan.message ??= { threadId: thread.id, offset: 0 };
          while (true) {
            if (requests === maximumRequests) return finish(scan);
            requests++;
            const messages = await client.listInboxThreadMessages(
              thread.id,
              scan.message.offset
            );
            if (messages.hasMore && !messages.items.length) throw incomplete();
            for (const message of messages.items) {
              if (message.channel !== 'email' || message.isOutbound === true) continue;
              if (!message.messageId || !message.date || message.isOutbound !== false) {
                ignoredUnidentifiable++;
                continue;
              }
              const time = Date.parse(message.date);
              if (time < start || time > scan.end || time <= state.activatedAt) continue;
              const payload: InboxEvent = {
                ...current,
                kind: 'inbound_email',
                threadId: thread.id,
                messageId: message.messageId,
                receivedAt: message.date,
                contactId: thread.contact?.id ?? null,
                sequenceId: thread.sequence?.id ?? null,
                from: message.fromAddress ?? null,
                to: message.to ?? [],
                subject: message.subject ?? null
              };
              const idempotencyKey = eventId(payload);
              const key = seenEntryKey(idempotencyKey);
              if (seen.has(key)) continue;
              seen.set(key, { key, at: time });
              events.push({ payload, idempotencyKey });
            }
            if (!messages.hasMore) break;
            scan.message.offset += messages.items.length;
          }
          scan.message = null;
          scan.previousThreadId = thread.id;
          scan.threadOffset++;
        }
        if (!page.hasMore) return finish(null);
      }
    }
  })
  .routingMatchers(async ({ auth }) => [await owner(new Client(auth))])
  .build();

export const inboundEmail = SlateTrigger.create(spec, {
  key: 'inbound_email',
  name: 'Inbound Email',
  description:
    'An inbound email was observed in a Reply inbox thread owned by the connected user.'
})
  .triggerGroup(inboxEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['threadId', 'contactId', 'sequenceId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'inbox.inbound_email',
    id: eventId(input),
    output: input
  }))
  .build();
