import {
  assertNewPageToken,
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { HarvestClient, parseTimeEntryChangeLink } from '../lib/client';
import { getHarvestAccounts } from '../lib/identity';
import { spec } from '../spec';

const overlap = 300_000;
const pageLimit = 10;
const pageHistoryLimit = pageLimit * 2;
const accountId = z.string().regex(/^[1-9]\d{0,19}$/);
const selectionSchema = z.object({
  accountId: accountId.describe('The Harvest account to watch.')
});
const instant = z.iso.datetime({ offset: true });
const reference = z.object({ id: z.int().positive(), name: z.string() });
const entry = z.object({
  id: z.int().positive(),
  updated_at: instant,
  spent_date: z.iso.date(),
  user: reference,
  project: reference,
  task: reference,
  hours: z.number(),
  is_running: z.boolean()
});
const paginationLink = z.string().min(1).max(4096);
const pageSchema = z.object({
  time_entries: z.array(entry).max(2000),
  links: z.object({ next: paginationLink.nullable() })
});
const eventSchema = z.object({ accountId, timeEntry: entry });
const stateSchema = z.object({
  accountId,
  startedAt: instant,
  through: instant,
  seen: z.record(z.string().regex(/^[1-9]\d*$/), instant),
  pending: z
    .object({
      until: instant,
      next: paginationLink,
      pagesRead: z.int().positive(),
      recentPages: z
        .array(z.string().regex(/^[A-Za-z0-9_-]{16}$/))
        .min(1)
        .max(pageHistoryLimit)
    })
    .optional()
});
const eventId = ({ accountId, timeEntry }: z.infer<typeof eventSchema>) =>
  `${accountId}:${timeEntry.id}:${timeEntry.updated_at}`;

export const timeEntryChanges = triggerGroup(spec, {
  key: 'time_entry_changes',
  name: 'Time Entry Changes',
  description: 'Watch visible time entry revisions in a Harvest account.',
  eventSchema,
  selectionSchema
})
  .selectionOptions({
    accountId: {
      list: async ctx => {
        if (ctx.input.pageToken !== null)
          throw createApiServiceError('Harvest accounts do not use pagination.');
        const { accounts } = await getHarvestAccounts(ctx.auth.token);
        const query = ctx.input.query?.toLowerCase();
        return {
          options: accounts
            .filter(
              account =>
                !query || `${account.name} ${account.id}`.toLowerCase().includes(query)
            )
            .map(account => ({ value: String(account.id), label: account.name })),
          nextPageToken: null
        };
      }
    }
  })
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { accountId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a Harvest account.'
      );
      const now = Math.floor(Date.now() / 1000) * 1000;
      const through = new Date(now).toISOString();
      const client = new HarvestClient({ token: ctx.auth.token, accountId });
      if (ctx.input.state == null) {
        // Confirm this credential can read the selected account before saving a baseline.
        parseWithServiceError(
          pageSchema,
          await client.listTimeEntryChanges(through, null),
          'Harvest returned invalid time entries or pagination.'
        );
        return {
          events: [],
          updatedState: { accountId, startedAt: through, through, seen: {} }
        };
      }
      const state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'Invalid Harvest poll state.'
      );
      const previous = Date.parse(state.through);
      const started = Date.parse(state.startedAt);
      const upper = state.pending ? Date.parse(state.pending.until) : now;
      if (
        state.accountId !== accountId ||
        started > previous ||
        previous > upper ||
        upper > now
      )
        throw createApiServiceError(
          'The Harvest poll checkpoint does not match this account or time.'
        );

      // Query one extra second to include the lower bound even if updated_since is exclusive.
      const lower = Math.max(started, previous - overlap);
      const updatedSince = new Date(lower - 1000).toISOString();
      const revisions = new Map<number, z.infer<typeof entry>>();
      const links = new Set(state.pending?.recentPages);
      let next = state.pending?.next ?? null;
      let pagesRead = state.pending?.pagesRead ?? 0;
      const continuationKey = (link: string, pageNumber: number) => {
        const { key, page } = parseTimeEntryChangeLink(link, updatedSince);
        if (page !== null && page !== pageNumber)
          throw createApiServiceError('Harvest returned a nonconsecutive time entry page.');
        return seenEntryKey(key);
      };
      if (
        state.pending &&
        (pagesRead % pageLimit !== 0 ||
          pagesRead > Number.MAX_SAFE_INTEGER - pageLimit - 1 ||
          links.size !== Math.min(pagesRead, pageHistoryLimit) ||
          state.pending.recentPages.at(-1) !==
            continuationKey(state.pending.next, pagesRead + 1))
      )
        throw createApiServiceError('Invalid Harvest time entry paging checkpoint.');

      for (let page = 0; page < pageLimit; page++) {
        const result: z.infer<typeof pageSchema> = parseWithServiceError(
          pageSchema,
          await client.listTimeEntryChanges(updatedSince, next),
          'Harvest returned invalid time entries or pagination.'
        );
        for (const item of result.time_entries) {
          if (revisions.has(item.id))
            throw createApiServiceError('Harvest repeated a time entry across pages.');
          revisions.set(item.id, item);
        }
        pagesRead++;
        next = result.links.next;
        if (next === null) break;
        assertNewPageToken(links, continuationKey(next, pagesRead + 1), () =>
          createApiServiceError('Harvest repeated a pagination link.')
        );
      }

      const keepFrom = Math.max(started, upper - overlap);
      // Retain deduplication for the old overlap until all its pages have been read.
      const seen = new Map(
        Object.entries(state.seen).filter(
          ([, updatedAt]) => Date.parse(updatedAt) >= (next === null ? keepFrom : lower)
        )
      );
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      for (const [entryId, item] of revisions) {
        const revision = Date.parse(item.updated_at);
        if (revision < lower || revision > upper) continue;
        const id = String(entryId);
        const prior = state.seen[id];
        if (prior !== undefined && Date.parse(prior) >= revision) continue;
        if (revision >= keepFrom) seen.set(id, item.updated_at);
        const payload = { accountId, timeEntry: item };
        events.push({ payload, idempotencyKey: eventId(payload) });
      }
      const until = new Date(upper).toISOString();
      return {
        events,
        updatedState: {
          accountId,
          startedAt: state.startedAt,
          through: next === null ? until : state.through,
          seen: Object.fromEntries(seen),
          ...(next === null
            ? {}
            : {
                pending: {
                  until,
                  next,
                  pagesRead,
                  recentPages: [...links].slice(-pageHistoryLimit)
                }
              })
        }
      };
    }
  })
  .routingMatchers(async ctx => {
    const { accounts } = await getHarvestAccounts(ctx.auth.token);
    return accounts.map(account => ({ accountId: String(account.id) }));
  })
  .build();

export const timeEntryChanged = SlateTrigger.create(spec, {
  key: 'time_entry_changed',
  name: 'Time Entry Changed',
  description: 'A new or revised time entry was observed in Harvest.'
})
  .triggerGroup(timeEntryChanges)
  .input(eventSchema)
  .output(
    entry.extend({
      accountId,
      projectId: z.int().positive(),
      userId: z.int().positive()
    })
  )
  .eventAttributes(['accountId', 'id', 'projectId', 'userId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'time_entry.changed',
    id: eventId(input),
    output: {
      ...input.timeEntry,
      accountId: input.accountId,
      projectId: input.timeEntry.project.id,
      userId: input.timeEntry.user.id
    }
  }))
  .build();
