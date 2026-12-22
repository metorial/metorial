import { createHash } from 'node:crypto';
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

const pageSize = 100;
const maxPages = 10;
const maxSeen = 3000;
const overlapMs = 60 * 60_000;
const timestamp = z.iso.datetime({ offset: true, local: true });
// Timestamps without an offset are UTC.
const epoch = (value: string) =>
  Date.parse(/(Z|[+-]\d{2}:?\d{2})$/.test(value) ? value : `${value}Z`);
const formSelection = z.object({
  formId: z.uuid().describe('The Insighto.ai form whose new submissions should be watched.')
});
const checkpoint = z
  .object({
    scope: z.string().min(1),
    activatedAt: z.int().nonnegative(),
    checkedThrough: z.int().nonnegative(),
    seen: z.array(seenEntrySchema).max(maxSeen)
  })
  .refine(value => value.checkedThrough >= value.activatedAt);
const conversation = z.object({
  id: z.uuid(),
  assistant_id: z.uuid(),
  widget_id: z.uuid(),
  device_type: z.string(),
  created_at: timestamp
});
const submission = z.object({
  id: z.uuid(),
  form_id: z.uuid().nullish(),
  conversation_id: z.uuid().nullish(),
  assistant_id: z.uuid().nullish(),
  widget_id: z.uuid().nullish(),
  field_values: z.record(z.string(), z.unknown()).optional(),
  created_at: timestamp
});
const conversationEvent = z.object({
  type: z.literal('conversation.created'),
  conversationId: z.uuid(),
  assistantId: z.uuid(),
  widgetId: z.uuid(),
  deviceType: z.string(),
  createdAt: timestamp
});
const submissionEvent = z.object({
  type: z.literal('captured_form.created'),
  submissionId: z.uuid(),
  formId: z.uuid(),
  conversationId: z.uuid().nullable(),
  assistantId: z.uuid().nullable(),
  widgetId: z.uuid().nullable(),
  fieldValues: z.record(z.string(), z.unknown()),
  createdAt: timestamp
});
const form = z.object({ id: z.uuid(), name: z.string().nullish() });
const scopeMatcher = (token: string) => ({
  credentialScope: createHash('sha256').update(token).digest('base64url')
});
type PageParams = { page: number; size: number };
type Window = { lower: number; now: number };

function readPage<Row>(schema: z.ZodType<Row>, value: unknown, page: number) {
  const { data } = parseWithServiceError(
    z.object({
      data: z.object({
        items: z.array(schema).max(pageSize),
        page: z.int().positive().nullish(),
        pages: z.int().nonnegative().nullish(),
        total: z.int().nonnegative().nullish(),
        next_page: z.int().positive().nullish()
      })
    }),
    value,
    'Insighto.ai returned an invalid list page.'
  );
  if (
    (data.page != null && data.page !== page) ||
    (data.next_page != null && data.next_page !== page + 1)
  ) {
    throw createApiServiceError('Insighto.ai returned inconsistent pagination.');
  }
  const more =
    data.next_page != null ||
    (data.pages != null
      ? page < data.pages
      : data.total != null
        ? page * pageSize < data.total
        : data.items.length === pageSize);
  const pages = data.pages ?? (data.total != null ? Math.ceil(data.total / pageSize) : null);
  return { rows: data.items, more, pages };
}

async function poll<Row, Payload extends { createdAt: string }>(options: {
  state: unknown;
  scope: string;
  row: z.ZodType<Row>;
  list: (params: PageParams, window: Window) => Promise<unknown>;
  map: (row: Row) => { idempotencyKey: string; payload: Payload };
  descendingCreatedAt?: true;
}) {
  const state = parseWithServiceError(
    checkpoint.nullish(),
    options.state,
    'The saved Insighto.ai checkpoint is invalid.'
  );
  if (state && state.scope !== options.scope) {
    throw createApiServiceError('The Insighto.ai checkpoint belongs to a different form.');
  }
  const now = Math.max(Date.now(), state?.checkedThrough ?? 0);
  const lower = state
    ? Math.max(state.activatedAt + 1, state.checkedThrough - overlapMs)
    : now;
  const events: { idempotencyKey: string; payload: Payload }[] = [];
  const seen = new Map(
    state?.seen.filter(entry => entry.at >= lower).map(entry => [entry.key, entry])
  );
  let previous = Number.POSITIVE_INFINITY;
  let page = 1;
  for (let read = 1; read <= maxPages; read++) {
    const result = readPage(
      options.row,
      await options.list({ page, size: pageSize }, { lower, now }),
      page
    );
    let reachedHistory = false;
    for (const row of result.rows) {
      const event = options.map(row);
      const at = epoch(event.payload.createdAt);
      if (options.descendingCreatedAt) {
        if (at > previous) {
          throw createApiServiceError(
            'Insighto.ai returned conversations outside descending creation order. The checkpoint was not advanced.'
          );
        }
        previous = at;
        if (at < lower) reachedHistory = true;
      }
      if (!state || at < lower || at > now) continue;
      const key = seenEntryKey(event.idempotencyKey);
      if (!seen.has(key)) {
        seen.set(key, { key, at });
        events.push(event);
      }
    }
    if (!result.more || reachedHistory) break;
    if (read === maxPages) {
      throw createApiServiceError(
        'The Insighto.ai scan exceeded ten pages. The checkpoint was not advanced.'
      );
    }
    // The order of captured forms is undocumented, so for a long history read
    // both ends; the newest rows are at one of them.
    const skipToEnd =
      !options.descendingCreatedAt && read === maxPages / 2 && (result.pages ?? 0) > maxPages;
    page = skipToEnd ? (result.pages as number) - maxPages / 2 + 1 : page + 1;
  }
  return {
    events,
    updatedState: {
      scope: options.scope,
      activatedAt: state?.activatedAt ?? now,
      checkedThrough: now,
      seen: pruneSeenEntries(seen.values(), {
        cutoff: now - overlapMs,
        maxEntries: maxSeen,
        onOverflow: () => {
          throw createApiServiceError(
            'The Insighto.ai scan exceeded its event history limit.'
          );
        }
      })
    }
  };
}

const utcDate = (time: number) => new Date(time).toISOString().slice(0, 10);
const oneDay = 24 * 60 * 60_000;

export const conversationEvents = triggerGroup(spec, {
  key: 'conversation_events',
  name: 'Conversation Events',
  description: 'Watch for new conversations visible to the connected Insighto.ai account.',
  eventSchema: conversationEvent
})
  .routingMatchers(async ({ auth }) => [scopeMatcher(auth.token)])
  .polling({
    intervalSeconds: 900,
    async pollEvents({ auth, input }) {
      const client = new Client(auth);
      return poll({
        state: input.state,
        scope: 'conversations',
        row: conversation,
        // List Conversations documents descending results for its creation
        // date range. No sort parameter is exposed.
        descendingCreatedAt: true,
        list: (params, { lower, now }) =>
          client.listConversations(
            { ...params, date_from: utcDate(lower), date_to: utcDate(now + oneDay) },
            'poll'
          ),
        map: row => ({
          idempotencyKey: row.id,
          payload: {
            type: 'conversation.created' as const,
            conversationId: row.id,
            assistantId: row.assistant_id,
            widgetId: row.widget_id,
            deviceType: row.device_type,
            createdAt: row.created_at
          }
        })
      });
    }
  })
  .build();

export const capturedFormEvents = triggerGroup(spec, {
  key: 'captured_form_events',
  name: 'Captured Form Events',
  description: 'Watch a selected Insighto.ai form for new submissions.',
  selectionSchema: formSelection,
  eventSchema: submissionEvent
})
  .selectionOptions({
    formId: {
      async list({ auth, input }) {
        const page =
          parseWithServiceError(
            z.int().positive().nullish(),
            input.pageToken,
            'Invalid Insighto.ai form page.'
          ) ?? 1;
        const client = new Client(auth);
        const result = readPage(
          form,
          await client.listForms({ page, size: pageSize }, 'poll'),
          page
        );
        const query = input.query?.trim().toLowerCase();
        return {
          options: result.rows
            .filter(row => !query || (row.name ?? row.id).toLowerCase().includes(query))
            .map(row => ({ value: row.id, label: row.name?.trim() || row.id })),
          nextPageToken: result.more ? page + 1 : null
        };
      }
    }
  })
  .routingMatchers(async ({ auth }) => [scopeMatcher(auth.token)])
  .polling({
    intervalSeconds: 900,
    async pollEvents({ auth, input }) {
      const { formId } = parseWithServiceError(
        formSelection,
        input.selection,
        'Select an Insighto.ai form.'
      );
      const client = new Client(auth);
      return poll({
        state: input.state,
        scope: formId,
        row: submission,
        list: params => client.listCapturedForms(formId, params, 'poll'),
        map: row => {
          if (row.form_id && row.form_id.toLowerCase() !== formId.toLowerCase()) {
            throw createApiServiceError(
              'Insighto.ai returned a submission for a different form.'
            );
          }
          return {
            idempotencyKey: row.id,
            payload: {
              type: 'captured_form.created' as const,
              submissionId: row.id,
              formId,
              conversationId: row.conversation_id ?? null,
              assistantId: row.assistant_id ?? null,
              widgetId: row.widget_id ?? null,
              fieldValues: row.field_values ?? {},
              createdAt: row.created_at
            }
          };
        }
      });
    }
  })
  .build();

export const conversationCreated = SlateTrigger.create(spec, {
  key: 'conversation_created',
  name: 'Conversation Created'
})
  .triggerGroup(conversationEvents)
  .input(conversationEvent)
  .output(conversationEvent.omit({ type: true }))
  .eventAttributes(['conversationId', 'assistantId', 'widgetId', 'deviceType'])
  .matches(value => conversationEvent.safeParse(value).success)
  .map(async ({ input: { type, ...output } }) => ({ type, id: output.conversationId, output }))
  .build();

export const capturedFormCreated = SlateTrigger.create(spec, {
  key: 'captured_form_created',
  name: 'Captured Form Created'
})
  .triggerGroup(capturedFormEvents)
  .input(submissionEvent)
  .output(submissionEvent.omit({ type: true }))
  .eventAttributes(['submissionId', 'formId', 'conversationId', 'assistantId'])
  .matches(value => submissionEvent.safeParse(value).success)
  .map(async ({ input: { type, ...output } }) => ({ type, id: output.submissionId, output }))
  .build();
