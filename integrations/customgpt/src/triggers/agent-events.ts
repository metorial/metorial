import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { CustomGPTClient, type PaginatedResponse, readPollingPagination } from '../lib/client';
import { spec } from '../spec';

const providerId = z.number().int().positive();
const sessionId = z.string().uuid();
const timestamp = z.iso.datetime();
const selectionSchema = z.object({
  projectId: providerId.describe('Agent ID to watch. Use List Agents to find it.')
});
const conversation = z.object({
  projectId: providerId,
  sessionId,
  createdAt: timestamp,
  name: z.string().nullable()
});
const message = z.object({
  projectId: providerId,
  sessionId,
  promptId: providerId,
  createdAt: timestamp,
  userQuery: z.string(),
  response: z.string(),
  citations: z.array(z.record(z.string(), z.unknown()))
});
const leadRow = z.object({
  project_id: providerId,
  session_id: sessionId,
  query_id: providerId,
  captured_at: z.string(),
  name: z.string().nullish(),
  email: z.string().nullish(),
  phone_number: z.string().nullish(),
  company: z.string().nullish(),
  other_data: z.record(z.string(), z.unknown()).nullish(),
  user_defined: z.record(z.string(), z.unknown()).nullish(),
  tags: z.array(z.string()).nullish()
});
const leadPage = z.object({
  data: z.array(leadRow)
});
const lead = z.object({
  projectId: providerId,
  sessionId,
  queryId: providerId,
  capturedAt: timestamp,
  name: leadRow.shape.name,
  email: leadRow.shape.email,
  phoneNumber: leadRow.shape.phone_number,
  company: leadRow.shape.company,
  otherData: leadRow.shape.other_data,
  customFields: leadRow.shape.user_defined,
  tags: leadRow.shape.tags
});

const maxRows = 2000;
const maxRequests = 40;
const overlapMs = 5 * 60_000;
const pageLayoutSchema = z.object({
  lastPage: z.int().positive(),
  perPage: z.int().positive(),
  total: z.int().nonnegative()
});
const pageBookmarkSchema = pageLayoutSchema
  .extend({
    currentPage: z.int().positive(),
    fingerprint: z.string().length(64)
  })
  .refine(
    page =>
      page.currentPage <= page.lastPage &&
      page.lastPage === Math.max(1, Math.ceil(page.total / page.perPage))
  );
const pageWindowSchema = z.object({
  to: z.int().nonnegative(),
  bookmark: pageBookmarkSchema.optional()
});
const messageWindowSchema = pageWindowSchema
  .extend({
    sessions: z.array(sessionId).max(maxRows),
    sessionIndex: z.int().nonnegative().optional()
  })
  .refine(
    state => state.sessionIndex === undefined || state.sessionIndex < state.sessions.length
  );
const stateSchema = selectionSchema.extend({
  connection: z.string().length(64),
  startedAt: z.number().int().nonnegative(),
  through: z.number().int().nonnegative(),
  seen: z.array(seenEntrySchema).max(maxRows),
  pageWindow: pageWindowSchema.optional(),
  messageWindow: messageWindowSchema.optional()
});
const connectionId = (token: string) => createHash('sha256').update(token).digest('hex');
const conversationId = (p: z.infer<typeof conversation>) => `${p.projectId}:${p.sessionId}`;
const messageId = (p: z.infer<typeof message>) =>
  `${p.projectId}:${p.sessionId}:${p.promptId}`;
const leadId = (p: z.infer<typeof lead>) =>
  `${p.projectId}:${p.sessionId}:${p.queryId}:${p.capturedAt}`;
type PageLayout = z.infer<typeof pageLayoutSchema>;
type PageBookmark = z.infer<typeof pageBookmarkSchema>;
type PollState = z.infer<typeof stateSchema>;
type WindowKey = 'pageWindow' | 'messageWindow';
type PageLoader<T> = (page: number) => Promise<PaginatedResponse<T>>;
type Budget = {
  hasRequests: () => boolean;
  request: <T>(load: () => Promise<T>) => Promise<T>;
  takeRows: (count: number) => boolean;
  limit: () => ReturnType<typeof createApiServiceError>;
};
type Window = { from: number; to: number };
type Candidate<T> = { payload: T; at: number; id: string };
const iso = (value: number) => new Date(value).toISOString();
function parseTime(value: string) {
  if (typeof value !== 'string')
    throw createApiServiceError('CustomGPT returned a missing timestamp.');
  // The conversation reference also shows SQL-style timestamps without an offset.
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(value)
    ? `${value.replace(' ', 'T')}Z`
    : value;
  const parsed = z.iso.datetime({ offset: true }).safeParse(normalized);
  if (!parsed.success) throw createApiServiceError('CustomGPT returned an invalid timestamp.');
  return Date.parse(parsed.data);
}

const paginationError = () =>
  createApiServiceError('CustomGPT returned inconsistent pagination.');
const sameLayout = (a: PageLayout, b: PageLayout) =>
  a.lastPage === b.lastPage && a.perPage === b.perPage && a.total === b.total;
const pageSize = (page: number, layout: PageLayout) =>
  Math.min(layout.perPage, layout.total - (page - 1) * layout.perPage);

async function loadPage<T>(budget: Budget, load: PageLoader<T>, page: number) {
  const result = await budget.request(() => load(page));
  if (
    result.currentPage !== page ||
    !pageLayoutSchema.safeParse(result).success ||
    result.lastPage !== Math.max(1, Math.ceil(result.total / result.perPage)) ||
    page > result.lastPage ||
    result.items.length !== pageSize(page, result)
  ) {
    throw paginationError();
  }
  return result;
}

// Offset pagination has no snapshot token. Verify the last consumed page before
// resuming; if the offsets moved, replay the stream without moving the time window.
async function readPageChunk<T>(
  budget: Budget,
  load: PageLoader<T>,
  key: (item: T) => string | number,
  visit: (items: T[]) => boolean,
  saved: PageBookmark | undefined,
  direction: 1 | -1,
  reset: () => void = () => {}
): Promise<{ done: true } | { done: false; bookmark?: PageBookmark }> {
  const first = await loadPage(budget, load, 1);
  const fingerprint = (items: T[]) =>
    createHash('sha256')
      .update(JSON.stringify(items.map(key)))
      .digest('hex');
  let bookmark: PageBookmark | undefined;
  if (
    saved &&
    (sameLayout(first, saved) ||
      // Ascending chronological listings are read backwards. New rows at the
      // tail do not shift an unchanged consumed page prefix.
      (direction === -1 && first.perPage === saved.perPage && first.total > saved.total))
  ) {
    const anchor =
      saved.currentPage === 1 ? first : await loadPage(budget, load, saved.currentPage);
    if (!sameLayout(first, anchor)) throw paginationError();
    const prefix = anchor.items.slice(0, pageSize(saved.currentPage, saved));
    if (fingerprint(prefix) === saved.fingerprint) bookmark = saved;
  }
  if (saved && !bookmark) reset();

  const last = direction === 1 ? first.lastPage : 1;
  const start = direction === 1 ? 1 : first.lastPage;
  let page = bookmark ? bookmark.currentPage + direction : start;
  while (page === 1 || budget.hasRequests()) {
    const result = page === 1 ? first : await loadPage(budget, load, page);
    if (!sameLayout(first, result)) throw paginationError();
    if (!budget.takeRows(result.items.length)) break;
    if (!visit(result.items) || page === last) return { done: true };
    bookmark = {
      currentPage: page,
      lastPage: result.lastPage,
      perPage: result.perPage,
      total: result.total,
      fingerprint: fingerprint(result.items)
    };
    page += direction;
  }
  return { done: false, bookmark };
}

function source<T extends Record<string, unknown>, K extends WindowKey>(
  key: string,
  name: string,
  eventSchema: z.ZodType<T>,
  windowKey: K,
  read: (
    client: CustomGPTClient,
    projectId: number,
    window: Window,
    budget: Budget,
    pending?: PollState[K]
  ) => Promise<{ rows: Candidate<T>[]; pending?: PollState[K] }>
) {
  return triggerGroup(spec, { key, name, eventSchema, selectionSchema })
    .routingMatchers(async ctx => [{ connection: connectionId(ctx.auth.token) }])
    .polling({
      intervalSeconds: 900,
      pollEvents: async ctx => {
        const { projectId } = parseWithServiceError(
          selectionSchema,
          ctx.input.selection,
          'Select a CustomGPT agent.'
        );
        const connection = connectionId(ctx.auth.token);
        const client = new CustomGPTClient({ token: ctx.auth.token });
        const saved =
          ctx.input.state == null
            ? null
            : parseWithServiceError(
                stateSchema,
                ctx.input.state,
                'Invalid CustomGPT polling checkpoint.'
              );
        const now = Date.now();
        if (
          !saved ||
          saved.projectId !== projectId ||
          saved.connection !== connection ||
          saved.through < saved.startedAt
        ) {
          if ((await client.getAgent(projectId)).projectId !== projectId) {
            throw createApiServiceError('CustomGPT returned a different agent.');
          }
          return {
            events: [],
            updatedState: { projectId, connection, startedAt: now, through: now, seen: [] }
          };
        }
        const from = Math.max(saved.startedAt, saved.through - overlapMs);
        const pending = saved[windowKey];
        const to = pending?.to ?? now - 60_000;
        if (pending && to <= saved.through) {
          throw createApiServiceError('Invalid CustomGPT polling checkpoint.');
        }
        if (to <= saved.through) return { events: [] };
        const limit = () => {
          ctx.warn('customgpt_poll_limit');
          return createApiServiceError(
            'CustomGPT exceeded the poll budget. No checkpoint was advanced.'
          );
        };
        let requests = 0;
        let rowsRemaining = maxRows;
        const budget: Budget = {
          hasRequests: () => requests < maxRequests,
          request: async load => {
            if (++requests > maxRequests) throw limit();
            return load();
          },
          takeRows: count => {
            if (count > maxRows) throw limit();
            if (count > rowsRemaining) return false;
            rowsRemaining -= count;
            return true;
          },
          limit
        };
        const { rows, pending: continuation } = await read(
          client,
          projectId,
          { from, to },
          budget,
          pending
        );
        if (rows.length > maxRows) throw limit();
        const seen = new Map(saved.seen.map(entry => [entry.key, entry.at]));
        const events: { payload: T; idempotencyKey: string }[] = [];
        for (const { id, at, payload } of rows) {
          if (at <= saved.startedAt || at < from || at > to) continue;
          const seenKey = seenEntryKey(id);
          if (seen.has(seenKey)) continue;
          seen.set(seenKey, at);
          events.push({
            payload: parseWithServiceError(
              eventSchema,
              payload,
              'CustomGPT returned an invalid activity event.'
            ),
            idempotencyKey: id
          });
        }
        // Never block a cursor on dedup history. On a replay after eviction,
        // the durable runtime still receives the same event idempotency key.
        const recent = pruneSeenEntries(
          [...seen].map(([key, at]) => ({ key, at })),
          {
            cutoff: continuation ? from : Math.max(saved.startedAt, to - overlapMs),
            maxEntries: maxRows
          }
        );
        return {
          events,
          updatedState: {
            projectId,
            connection,
            startedAt: saved.startedAt,
            through: continuation ? saved.through : to,
            seen: recent,
            ...(continuation && { [windowKey]: continuation })
          }
        };
      }
    })
    .build();
}

// https://docs.customgpt.ai/reference/get_api-v1-projects-projectid-conversations
export const conversationEvents = source(
  'conversation_events',
  'Conversation Events',
  conversation,
  'pageWindow',
  async (client, projectId, { from, to }, budget, pending) => {
    const rows: Candidate<z.infer<typeof conversation>>[] = [];
    const batch = await readPageChunk(
      budget,
      page =>
        client.listConversations(projectId, {
          page,
          order: 'asc',
          orderBy: 'created_at',
          userFilter: 'all',
          forPolling: true
        }),
      row => `${row.sessionId}:${row.createdAt}`,
      result => {
        let hasRecent = result.length === 0;
        for (const row of result) {
          const at = parseTime(row.createdAt);
          if (at < from) continue;
          hasRecent = true;
          if (at > to) continue;
          const payload = {
            projectId,
            sessionId: row.sessionId,
            name: row.name,
            createdAt: iso(at)
          };
          rows.push({ payload, at, id: conversationId(payload) });
        }
        return hasRecent;
      },
      pending?.bookmark,
      -1
    );
    return batch.done ? { rows } : { rows, pending: { to, bookmark: batch.bookmark } };
  }
);

// https://docs.customgpt.ai/reference/get_api-v1-projects-projectid-conversations-sessionid-messages
export const messageEvents = source(
  'message_events',
  'Message Events',
  message,
  'messageWindow',
  async (client, projectId, { from, to }, budget, pending) => {
    const rows: Candidate<z.infer<typeof message>>[] = [];
    let sessions = pending?.sessions ?? [];
    if (pending?.sessionIndex === undefined) {
      const discovered = new Set(sessions);
      const batch = await readPageChunk(
        budget,
        page =>
          client.listConversations(projectId, {
            page,
            order: 'asc',
            orderBy: 'id',
            userFilter: 'all',
            lastUpdatedAfter: iso(from - 1000),
            forPolling: true
          }),
        row => row.sessionId,
        conversations => {
          for (const row of conversations) {
            const sid = parseWithServiceError(
              sessionId,
              row.sessionId,
              'CustomGPT returned an invalid conversation ID.'
            );
            if (discovered.has(sid)) throw paginationError();
            discovered.add(sid);
            if (discovered.size > maxRows) throw budget.limit();
          }
          return true;
        },
        pending?.bookmark,
        1,
        () => discovered.clear()
      );
      sessions = [...discovered];
      if (!batch.done) {
        return { rows, pending: { to, sessions, bookmark: batch.bookmark } };
      }
    }

    for (
      let sessionIndex = pending?.sessionIndex ?? 0;
      sessionIndex < sessions.length;
      sessionIndex++
    ) {
      const sid = sessions[sessionIndex]!;
      if (!budget.hasRequests()) return { rows, pending: { to, sessions, sessionIndex } };
      const batch = await readPageChunk(
        budget,
        page => client.listMessages(projectId, sid, { page, order: 'asc', forPolling: true }),
        item => item.promptId,
        items => {
          let hasRecent = items.length === 0;
          for (const item of items) {
            const at = parseTime(item.createdAt);
            if (at < from) continue;
            hasRecent = true;
            if (at > to) continue;
            const payload = {
              projectId,
              sessionId: sid,
              promptId: item.promptId,
              createdAt: iso(at),
              userQuery: item.userQuery,
              response: item.openaiResponse,
              citations: item.citations
            };
            rows.push({ payload, at, id: messageId(payload) });
          }
          return hasRecent;
        },
        pending?.sessionIndex === sessionIndex ? pending.bookmark : undefined,
        -1
      ).catch(error => {
        // A conversation deleted after discovery must not block the saved window.
        if (getUpstreamErrorStatus(error) === 404) return { done: true as const };
        throw error;
      });
      if (!batch.done) {
        return { rows, pending: { to, sessions, sessionIndex, bookmark: batch.bookmark } };
      }
    }
    return { rows };
  }
);

// https://docs.customgpt.ai/reference/get_api-v1-projects-projectid-reports-leads
export const leadEvents = source(
  'lead_events',
  'Lead Events',
  lead,
  'pageWindow',
  async (client, projectId, { from, to }, budget, pending) => {
    const rows: Candidate<z.infer<typeof lead>>[] = [];
    const batch = await readPageChunk(
      budget,
      async page => {
        const report = await client.getReport(projectId, 'leads', {
          start_date: iso(from - 1000),
          end_date: iso(to),
          page: String(page),
          limit: '100'
        });
        const result = parseWithServiceError(
          leadPage,
          report,
          'CustomGPT returned an invalid lead report page.'
        );
        return {
          ...readPollingPagination(report),
          items: result.data
        };
      },
      row => `${row.project_id}:${row.session_id}:${row.query_id}:${row.captured_at}`,
      items => {
        for (const row of items) {
          if (row.project_id !== projectId)
            throw createApiServiceError('CustomGPT returned a lead for a different agent.');
          const at = parseTime(row.captured_at);
          const payload = {
            projectId,
            sessionId: row.session_id,
            queryId: row.query_id,
            capturedAt: iso(at),
            name: row.name,
            email: row.email,
            phoneNumber: row.phone_number,
            company: row.company,
            otherData: row.other_data,
            customFields: row.user_defined,
            tags: row.tags
          };
          rows.push({ payload, at, id: leadId(payload) });
        }
        return true;
      },
      pending?.bookmark,
      1
    );
    return batch.done ? { rows } : { rows, pending: { to, bookmark: batch.bookmark } };
  }
);

export const conversationStarted = SlateTrigger.create(spec, {
  key: 'conversation_started',
  name: 'Conversation Started'
})
  .triggerGroup(conversationEvents)
  .input(conversation)
  .output(conversation)
  .eventAttributes(['projectId', 'sessionId'])
  .matches(payload => conversation.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'conversation.started',
    id: conversationId(input),
    output: input
  }))
  .build();

export const messageSent = SlateTrigger.create(spec, {
  key: 'message_sent',
  name: 'Message Sent'
})
  .triggerGroup(messageEvents)
  .input(message)
  .output(message)
  .eventAttributes(['projectId', 'sessionId', 'promptId'])
  .matches(payload => message.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'message.sent', id: messageId(input), output: input }))
  .build();

export const leadCaptured = SlateTrigger.create(spec, {
  key: 'lead_captured',
  name: 'Lead Captured'
})
  .triggerGroup(leadEvents)
  .input(lead)
  .output(lead)
  .eventAttributes(['projectId', 'sessionId', 'queryId'])
  .matches(payload => lead.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'lead.captured', id: leadId(input), output: input }))
  .build();
