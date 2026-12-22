import {
  assertNewPageToken,
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { type Client, createClient } from '../lib/client';
import { kitServiceError } from '../lib/errors';
import { spec } from '../spec';

const DAY = 86_400_000;
const OVERLAP = 2 * DAY;
const PAGE_SIZE = 100;
const PAGES_PER_POLL = 2;
const MAX_CURSORS = 64;
const MAX_SEEN = 5_000;

const id = z.number().int().positive();
const timestamp = z.iso.datetime({ offset: true });
const accountSchema = z.object({ account: z.object({ id }) });
const cursor = z.string().min(1).max(1024);
const page = z.object({
  broadcasts: z
    .array(
      z.object({
        id,
        publication_id: id.nullish(),
        subject: z.string().nullable(),
        send_at: timestamp.nullable(),
        status: z.string()
      })
    )
    .max(PAGE_SIZE),
  pagination: z.object({ has_next_page: z.boolean(), end_cursor: cursor.nullable() })
});
const ms = z.number().int().nonnegative();
const savedState = z
  .object({
    accountId: id,
    startedAt: ms,
    through: ms,
    seen: z.array(seenEntrySchema).max(MAX_SEEN),
    scan: z.object({ end: ms, cursors: z.array(cursor).min(1).max(MAX_CURSORS) }).optional()
  })
  .refine(
    state =>
      state.through >= state.startedAt &&
      (!state.scan ||
        (state.scan.end > state.through && state.scan.end <= state.through + DAY))
  );
const output = z.object({
  accountId: id,
  broadcastId: id,
  publicationId: id.nullable(),
  subject: z.string().nullable(),
  scheduledSendAt: timestamp
});
const event = output.extend({ type: z.literal('broadcast.completed') });
const eventKey = (row: z.infer<typeof event>) =>
  `convertkit:${row.accountId}:broadcast.completed:${row.broadcastId}`;

const getAccountId = async (client: Client) =>
  parseWithServiceError(
    accountSchema,
    await client.getAccount(),
    'Kit did not return a valid account ID.'
  ).account.id;

const day = (at: number) => new Date(at).toISOString().slice(0, 10);

export const broadcastEvents = triggerGroup(spec, {
  key: 'broadcast_events',
  name: 'Broadcast Events',
  eventSchema: event
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const state =
        ctx.input.state === null
          ? null
          : parseWithServiceError(
              savedState,
              ctx.input.state,
              'Invalid saved Kit broadcast checkpoint.'
            );
      const client = createClient(ctx.auth);
      const accountId = await getAccountId(client);
      const now = Date.now();
      if (!state)
        return {
          events: [],
          updatedState: { accountId, startedAt: now, through: now, seen: [] }
        };
      if (state.accountId !== accountId)
        throw kitServiceError('The connected Kit account changed.');
      const end = state.scan?.end ?? Math.min(now, state.through + DAY);
      if (end <= state.through) return { events: [] };

      const floor = Math.max(state.startedAt, state.through - OVERLAP);
      const seen = new Map(state.seen.map(entry => [entry.key, entry]));
      const cursors = new Set(state.scan?.cursors);
      let after = state.scan?.cursors.at(-1);
      const events: { payload: z.infer<typeof event>; idempotencyKey: string }[] = [];

      for (let i = 0; i < PAGES_PER_POLL; i++) {
        const result = await client.listBroadcasts({
          status: 'completed',
          // Kit's query uses dates. Pad for date boundaries, then enforce the exact window locally.
          sentAfter: day(floor - DAY),
          sentBefore: day(end + DAY),
          perPage: PAGE_SIZE,
          after,
          slim: true
        });
        const batch = parseWithServiceError(
          page,
          result,
          'Kit returned an invalid broadcast page.'
        );
        for (const row of batch.broadcasts) {
          if (row.status !== 'completed' || !row.send_at) continue;
          const at = Date.parse(row.send_at);
          if (at < floor || at >= end) continue;
          const payload = {
            type: 'broadcast.completed' as const,
            accountId,
            broadcastId: row.id,
            publicationId: row.publication_id ?? null,
            subject: row.subject,
            scheduledSendAt: row.send_at
          };
          const idempotencyKey = eventKey(payload);
          const key = seenEntryKey(idempotencyKey);
          if (seen.has(key)) continue;
          seen.set(key, { key, at });
          events.push({ payload, idempotencyKey });
        }

        if (!batch.pagination.has_next_page) {
          after = undefined;
          break;
        }
        after = batch.pagination.end_cursor ?? undefined;
        if (!after) throw kitServiceError('Kit omitted the next broadcast cursor.');
        assertNewPageToken(cursors, after, () =>
          kitServiceError('Kit repeated a broadcast cursor.')
        );
        if (cursors.size > MAX_CURSORS)
          throw kitServiceError('Kit broadcast scan exceeded its page limit.');
      }

      const through = after ? state.through : end;
      return {
        events,
        updatedState: {
          accountId,
          startedAt: state.startedAt,
          through,
          seen: pruneSeenEntries(seen.values(), {
            cutoff: Math.max(state.startedAt, through - OVERLAP),
            maxEntries: MAX_SEEN,
            onOverflow: () => {
              throw kitServiceError('Kit broadcast scan exceeded its deduplication limit.');
            }
          }),
          ...(after ? { scan: { end, cursors: [...cursors] } } : {})
        }
      };
    }
  })
  .routingMatchers(async ctx => [{ accountId: await getAccountId(createClient(ctx.auth)) }])
  .build();

export const broadcastCompleted = SlateTrigger.create(spec, {
  key: 'broadcast_completed',
  name: 'Broadcast Completed',
  description: 'Detect a Kit broadcast whose email send has completed.'
})
  .triggerGroup(broadcastEvents)
  .input(event)
  .output(output)
  .eventAttributes(['accountId', 'broadcastId', 'publicationId'])
  .matches(payload => event.safeParse(payload).success)
  .map(async ({ input: { type, ...fields } }) => ({
    type,
    id: eventKey({ type, ...fields }),
    output: fields
  }))
  .build();
