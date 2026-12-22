import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { BusinessClient } from '../lib/client';
import { spec } from '../spec';

const pageSize = 100;
const maxPages = 10;
const maxEvents = 2000;
const maxCandidateChats = 4000;
const maxCandidateKeys = 8000;
const candidateRetention = 7 * 24 * 60 * 60 * 1000;
const maxWindow = 3_600_000;
const overlap = 120_000;
const delay = 60_000;
const id = z.string().min(1).max(256);
const compositeId = z.string().min(1);
const uuid = z.uuid();
const date = z.string().datetime({ offset: true });
// The API documents no offset, so zoneless timestamps are read as UTC.
const providerDate = z
  .string()
  .datetime({ offset: true, local: true })
  .transform(value => (/(Z|[+-]\d\d:?\d\d)$/.test(value) ? value : `${value}Z`));
const selectionSchema = z.object({
  botId: uuid
    .optional()
    .describe('Required for an account connection. Find the bot with list_bots.'),
  workspaceId: uuid
    .optional()
    .describe('Optional workspace ID from list_bots for an account connection.')
});
const millis = z.number().int().nonnegative();
const digest = z.string().length(64);
const candidateProgress = z.object({
  through: millis,
  throughKey: seenEntrySchema.shape.key.optional(),
  keys: z.array(seenEntrySchema.shape.key).max(maxEvents)
});
const candidateCheckpoint = z.object({
  chat: seenEntrySchema.shape.key,
  creation: candidateProgress.optional(),
  message: candidateProgress.optional(),
  form: candidateProgress.optional()
});
const candidateKinds = ['creation', 'message', 'form'] as const;
type CandidateKind = (typeof candidateKinds)[number];
const latestCandidateAt = (entry: z.infer<typeof candidateCheckpoint>) =>
  Math.max(...candidateKinds.map(kind => entry[kind]?.through ?? 0));
function keepRecentCandidates(entry: z.infer<typeof candidateCheckpoint>, floor: number) {
  const recent: z.infer<typeof candidateCheckpoint> = { chat: entry.chat };
  for (const kind of candidateKinds) {
    const progress = entry[kind];
    if (progress && progress.through > floor) recent[kind] = progress;
  }
  return recent;
}
const checkpoint = z.object({
  source: digest,
  startedAt: millis,
  through: millis,
  pendingUntil: millis.optional(),
  windowMs: z.number().int().min(1).max(maxWindow),
  seen: z.array(seenEntrySchema).max(maxEvents),
  candidateFloor: millis.optional(),
  candidates: z.array(candidateCheckpoint).max(maxCandidateChats).optional()
});

// https://docs.botsonic.com/reference/get_all_conversations_v1_business_bot_data_conversations_all_get.md
const submittedForm = z.object({
  form_id: id,
  submitted_form_id: id,
  skip_submission: z.boolean().nullish(),
  form_field: z.record(z.string(), z.unknown())
});
const conversation = z.object({
  chat_id: uuid,
  bot_id: uuid,
  num_messages: z.number().int().nonnegative(),
  source: z.string().nullish(),
  is_resolved: z.boolean().nullish(),
  chat_ended: z.boolean().nullish(),
  created_at: providerDate,
  updated_at: providerDate,
  chat_data: z.array(
    z.object({
      id: uuid.nullish(),
      created_at: providerDate.nullish(),
      message: z.string(),
      submitted_form_field_data: submittedForm.nullish()
    })
  )
});
const pageSchema = z.object({
  items: z.array(conversation).max(pageSize),
  page: z.number().int().positive().optional(),
  size: z.number().int().positive().max(pageSize).optional(),
  total: z.number().int().nonnegative().optional(),
  pages: z.number().int().nonnegative().optional()
});
const conversationOutput = z.object({
  botId: uuid,
  chatId: uuid,
  createdAt: date,
  updatedAt: date,
  messageCount: z.number().int(),
  source: z.string().nullish(),
  resolved: z.boolean().nullish(),
  ended: z.boolean().nullish()
});
const messageOutput = z.object({
  botId: uuid,
  chatId: uuid,
  messageId: uuid,
  createdAt: date,
  text: z.string()
});
const formOutput = z.object({
  botId: uuid,
  chatId: uuid,
  formId: id,
  submissionId: id,
  createdAt: date,
  values: z.array(z.record(z.string(), z.unknown()))
});
const created = z.object({
  type: z.literal('conversation.created'),
  id: compositeId,
  data: conversationOutput
});
const updated = z.object({
  type: z.literal('conversation.updated'),
  id: compositeId,
  data: conversationOutput
});
const message = z.object({
  type: z.literal('message.created'),
  id: compositeId,
  data: messageOutput
});
const form = z.object({
  type: z.literal('form.submitted'),
  id: compositeId,
  data: formOutput
});
const eventSchema = z.discriminatedUnion('type', [created, updated, message, form]);
type Event = z.infer<typeof eventSchema>;
type StagedEvent = {
  payload: Event;
  idempotencyKey: string;
  key: string;
  at: number;
  candidate?: { chat: string; kind: CandidateKind };
};
const compareEvents = (a: StagedEvent, b: StagedEvent) =>
  a.at - b.at || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

function recordCandidate(
  entry: z.infer<typeof candidateCheckpoint>,
  kind: CandidateKind,
  at: number,
  key: string
) {
  const progress = entry[kind];
  if (!progress || at > progress.through) {
    entry[kind] = { through: at, keys: [key] };
  } else if (at === progress.through) {
    if (progress.throughKey !== undefined || progress.keys.length === maxEvents) {
      // Events at this timestamp are drained in key order. Preserve any exact
      // keys above the new frontier from older polls that did not have a tie.
      progress.throughKey = key;
      progress.keys = progress.keys.filter(previous => previous > key);
    } else {
      progress.keys.push(key);
    }
  }
}
type Submission = {
  formId: string;
  createdAt?: string;
  skipped: boolean;
  values: Record<string, unknown>[];
};
const credentialId = (token: string) => createHash('sha256').update(token).digest('hex');
const eventId = (...parts: string[]) => JSON.stringify(parts);

export const conversations = triggerGroup(spec, {
  key: 'conversations',
  name: 'Conversations',
  description:
    'Watch new and updated conversations, new chat messages, and user form submissions.',
  selectionSchema,
  eventSchema
})
  .routingMatchers(async ctx => [{ credential: credentialId(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { botId, workspaceId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection ?? {},
        'Invalid Botsonic bot selection.'
      );
      if (ctx.auth.credentialType === 'account' && !botId) {
        throw createApiServiceError(
          'Select a Botsonic bot from list_bots for an account connection.'
        );
      }
      const source = createHash('sha256')
        .update(JSON.stringify([ctx.auth.token, ctx.auth.credentialType, botId, workspaceId]))
        .digest('hex');
      const client = new BusinessClient(
        ctx.auth.token,
        ctx.auth.credentialType,
        botId,
        workspaceId
      );
      const now = Date.now();
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'Invalid Botsonic polling checkpoint.'
            );
      const readPage = async (page: number, size: number, from: number, to: number) => {
        const result = parseWithServiceError(
          pageSchema,
          await client.listConversations({
            page,
            size,
            sortBy: 'recent',
            sortOrder: 'asc',
            updatedAfter: new Date(from).toISOString(),
            updatedBefore: new Date(to).toISOString()
          }),
          'Botsonic returned an invalid conversation page.'
        );
        if (result.page !== undefined && result.page !== page) {
          throw createApiServiceError('Botsonic returned the wrong conversation page.');
        }
        if (botId && result.items.some(item => item.bot_id !== botId)) {
          throw createApiServiceError('Botsonic returned a conversation for a different bot.');
        }
        return result;
      };
      if (!saved || saved.source !== source) {
        await readPage(1, 1, now - 1000, now);
        return {
          events: [],
          updatedState: {
            source,
            startedAt: now,
            through: now,
            windowMs: maxWindow,
            seen: [],
            candidateFloor: now,
            candidates: []
          }
        };
      }

      const from = Math.max(saved.startedAt, saved.through - overlap);
      const to = saved.pendingUntil ?? Math.min(now - delay, saved.through + saved.windowMs);
      if (to <= saved.through) return { events: [] };
      const retryNarrower = () => {
        if (saved.pendingUntil !== undefined) {
          throw createApiServiceError('The pending Botsonic window exceeded its page limit.');
        }
        const span = to - saved.through;
        if (span <= 1) {
          throw createApiServiceError('The Botsonic polling window exceeded its page limit.');
        }
        ctx.warn('botsonic_conversation_poll_limit');
        return { events: [], updatedState: { ...saved, windowMs: Math.floor(span / 2) } };
      };
      const readWindow = async () => {
        const rows = new Map<string, z.infer<typeof conversation>>();
        let expectedPages: number | undefined;
        let expectedTotal: number | undefined;
        for (let page = 1; page <= maxPages; page++) {
          const result = await readPage(page, pageSize, from - 1, to + 1);
          const size = result.size ?? pageSize;
          const pages =
            result.pages ??
            (result.total === undefined ? undefined : Math.ceil(result.total / size));
          if (
            (pages !== undefined && expectedPages !== undefined && pages !== expectedPages) ||
            (result.total !== undefined &&
              expectedTotal !== undefined &&
              result.total !== expectedTotal)
          ) {
            throw createApiServiceError(
              'Botsonic conversation pagination changed during polling.'
            );
          }
          expectedPages ??= pages;
          expectedTotal ??= result.total;
          if (expectedPages !== undefined && expectedPages > maxPages) return null;
          for (const row of result.items) {
            const chat = eventId(row.bot_id, row.chat_id);
            if (rows.has(chat)) {
              throw createApiServiceError('Botsonic repeated a conversation during polling.');
            }
            rows.set(chat, row);
          }
          if (
            expectedPages === undefined ? result.items.length < size : page >= expectedPages
          ) {
            if (expectedTotal !== undefined && expectedTotal !== rows.size) {
              throw createApiServiceError(
                'Botsonic returned an incomplete conversation window.'
              );
            }
            return rows;
          }
        }
        return null;
      };
      const firstRead = await readWindow();
      if (!firstRead) return retryNarrower();
      const confirmed = await readWindow();
      if (!confirmed) return retryNarrower();
      // The public API offers offset pages, not a cursor or snapshot token. Compare
      // complete reads so an offset shift cannot silently commit an incomplete window.
      if (
        firstRead.size !== confirmed.size ||
        [...firstRead].some(
          ([key, row]) => JSON.stringify(row) !== JSON.stringify(confirmed.get(key))
        )
      ) {
        throw createApiServiceError(
          'Botsonic conversations changed during polling. Retry the window.'
        );
      }

      const seen = new Map(saved.seen.map(entry => [entry.key, entry.at]));
      // Start tracking immutable candidates independently of the mutable last-update
      // window. Legacy checkpoints only retained overlap IDs, so do not replay history
      // from before their last completed window on upgrade.
      const candidateFloor = Math.max(
        saved.candidateFloor ?? saved.through,
        to - candidateRetention
      );
      const candidates = new Map(
        (saved.candidates ?? [])
          .filter(entry => latestCandidateAt(entry) > candidateFloor)
          .map(entry => [entry.chat, keepRecentCandidates(entry, candidateFloor)])
      );
      let staged = new Map<string, StagedEvent>();
      let pending = false;
      const trimBatch = () => {
        if (staged.size <= maxEvents) return;
        pending = true;
        staged = new Map(
          [...staged.values()]
            .sort(compareEvents)
            .slice(0, maxEvents)
            .map(event => [event.key, event])
        );
      };
      const stage = (event: StagedEvent) => {
        if (seen.has(event.key) || staged.has(event.key)) return;
        staged.set(event.key, event);
        // Keep only a bounded prefix, regardless of transcript size or input order.
        if (staged.size >= maxEvents * 2) trimBatch();
      };
      for (const [chat, row] of confirmed) {
        const modified = Date.parse(row.updated_at);
        if (modified < from || modified > to) continue;
        const chatKey = seenEntryKey(chat);
        const previous = candidates.get(chatKey);
        const previousKeys = {
          creation: new Set(previous?.creation?.keys),
          message: new Set(previous?.message?.keys),
          form: new Set(previous?.form?.keys)
        };
        const candidate = (kind: CandidateKind, payload: Event, at: number) => {
          const before = previous?.[kind];
          if (at <= candidateFloor || at > to || (before && at < before.through)) return;
          const idempotencyKey = eventId(payload.type, payload.id);
          const key = seenEntryKey(idempotencyKey);
          if (
            before &&
            at === before.through &&
            ((before.throughKey !== undefined && key <= before.throughKey) ||
              previousKeys[kind].has(key))
          ) {
            return;
          }
          stage({ payload, at, idempotencyKey, key, candidate: { chat: chatKey, kind } });
        };
        const createdAt = Date.parse(row.created_at);
        const data = {
          botId: row.bot_id,
          chatId: row.chat_id,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
          messageCount: row.num_messages,
          source: row.source,
          resolved: row.is_resolved,
          ended: row.chat_ended
        };
        candidate('creation', { type: 'conversation.created', id: chat, data }, createdAt);
        if (modified > createdAt && modified > saved.startedAt) {
          const revision: Event = {
            type: 'conversation.updated',
            id: eventId(row.bot_id, row.chat_id, row.updated_at),
            data
          };
          const idempotencyKey = eventId(revision.type, revision.id);
          const key = seenEntryKey(idempotencyKey);
          stage({ payload: revision, at: modified, idempotencyKey, key });
        }

        const submissions = new Map<string, Submission>();
        for (const item of row.chat_data) {
          if (item.id && item.created_at) {
            candidate(
              'message',
              {
                type: 'message.created',
                id: eventId(row.bot_id, row.chat_id, item.id),
                data: {
                  botId: row.bot_id,
                  chatId: row.chat_id,
                  messageId: item.id,
                  createdAt: item.created_at,
                  text: item.message
                }
              },
              Date.parse(item.created_at)
            );
          }
          const submitted = item.submitted_form_field_data;
          if (submitted) {
            const submission: Submission = submissions.get(submitted.submitted_form_id) ?? {
              formId: submitted.form_id,
              skipped: false,
              values: []
            };
            if (submission.formId !== submitted.form_id) {
              throw createApiServiceError(
                'Botsonic returned conflicting identities for a form submission.'
              );
            }
            submission.skipped ||= submitted.skip_submission === true;
            if (
              item.created_at &&
              Date.parse(item.created_at) <= to &&
              (!submission.createdAt ||
                Date.parse(item.created_at) < Date.parse(submission.createdAt))
            ) {
              submission.createdAt = item.created_at;
            }
            if (!item.created_at || Date.parse(item.created_at) <= to) {
              submission.values.push(submitted.form_field);
            }
            submissions.set(submitted.submitted_form_id, submission);
          }
        }
        for (const [submissionId, submission] of submissions) {
          if (submission.skipped || !submission.createdAt) continue;
          candidate(
            'form',
            {
              type: 'form.submitted',
              id: eventId(row.bot_id, row.chat_id, submissionId),
              data: {
                botId: row.bot_id,
                chatId: row.chat_id,
                formId: submission.formId,
                submissionId,
                createdAt: submission.createdAt,
                values: submission.values
              }
            },
            Date.parse(submission.createdAt)
          );
        }
      }
      trimBatch();
      const events = [...staged.values()].sort(compareEvents);
      for (const { candidate, at, key } of events) {
        if (!candidate) {
          seen.set(key, at);
          continue;
        }
        const progress = candidates.get(candidate.chat) ?? { chat: candidate.chat };
        recordCandidate(progress, candidate.kind, at, key);
        candidates.set(candidate.chat, progress);
      }
      const byCandidateTime = [...candidates.values()].sort(
        (a, b) => latestCandidateAt(b) - latestCandidateAt(a)
      );
      let candidateKeys = 0;
      let nextCandidateFloor = candidateFloor;
      for (const [index, entry] of byCandidateTime.entries()) {
        for (const kind of candidateKinds) {
          const progress = entry[kind];
          if (progress)
            candidateKeys += progress.keys.length + Number(progress.throughKey !== undefined);
        }
        if (index >= maxCandidateChats || candidateKeys > maxCandidateKeys) {
          if (pending) {
            // Evicting candidate progress while a window is unfinished could replay
            // already published events or discard an undrained part of the window.
            throw createApiServiceError(
              'The pending Botsonic window exceeded its history limit.'
            );
          }
          // Do not retain only some IDs at the same timestamp; move beyond it.
          nextCandidateFloor = latestCandidateAt(entry);
          ctx.warn('botsonic_candidate_history_limit');
          break;
        }
      }
      const through = pending ? saved.through : to;
      const recent = [...seen].filter(([, at]) => at >= through - overlap);
      if (recent.length > maxEvents) {
        throw createApiServiceError(
          'The Botsonic revision deduplication history exceeded its limit.'
        );
      }
      return {
        events: events.map(({ payload, idempotencyKey }) => ({ payload, idempotencyKey })),
        updatedState: {
          ...saved,
          through,
          pendingUntil: pending ? to : undefined,
          windowMs: pending ? saved.windowMs : Math.min(maxWindow, saved.windowMs * 2),
          seen: recent.map(([key, at]) => ({ key, at })),
          candidateFloor: nextCandidateFloor,
          candidates: byCandidateTime
            .filter(entry => latestCandidateAt(entry) > nextCandidateFloor)
            .map(entry => keepRecentCandidates(entry, nextCandidateFloor))
        }
      };
    }
  })
  .build();

export const conversationCreated = SlateTrigger.create(spec, {
  key: 'conversation_created',
  name: 'Conversation Created'
})
  .triggerGroup(conversations)
  .input(created)
  .output(conversationOutput)
  .eventAttributes(['botId', 'chatId', 'source'])
  .matches(payload => created.safeParse(payload).success)
  .map(async ({ input }) => ({ type: input.type, id: input.id, output: input.data }))
  .build();

export const conversationUpdated = SlateTrigger.create(spec, {
  key: 'conversation_updated',
  name: 'Conversation Updated'
})
  .triggerGroup(conversations)
  .input(updated)
  .output(conversationOutput)
  .eventAttributes(['botId', 'chatId', 'source', 'ended', 'resolved'])
  .matches(payload => updated.safeParse(payload).success)
  .map(async ({ input }) => ({ type: input.type, id: input.id, output: input.data }))
  .build();

export const messageCreated = SlateTrigger.create(spec, {
  key: 'message_created',
  name: 'Message Created'
})
  .triggerGroup(conversations)
  .input(message)
  .output(messageOutput)
  .eventAttributes(['botId', 'chatId', 'messageId'])
  .matches(payload => message.safeParse(payload).success)
  .map(async ({ input }) => ({ type: input.type, id: input.id, output: input.data }))
  .build();

export const formSubmitted = SlateTrigger.create(spec, {
  key: 'form_submitted',
  name: 'User Form Submitted'
})
  .triggerGroup(conversations)
  .input(form)
  .output(formOutput)
  .eventAttributes(['botId', 'chatId', 'formId', 'submissionId'])
  .matches(payload => form.safeParse(payload).success)
  .map(async ({ input }) => ({ type: input.type, id: input.id, output: input.data }))
  .build();
