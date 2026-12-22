import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { ConveyorClient } from '../lib/client';
import { spec } from '../spec';

const day = 24 * 60 * 60_000;
const maxPages = 50;
const stateSchema = z.object({
  startedAt: z.number(),
  since: z.number(),
  seen: z.array(z.tuple([z.string(), z.number()]))
});
const text = z.string().nullish();

type Page = { rows: unknown[]; page: number; totalPages: number };

// The list order is undocumented, so a long list is read from both ends.
const readPages = async (
  load: (page: number) => Promise<Page>,
  warn: (message: string) => void
) => {
  const rows: unknown[] = [];
  let page = 1;
  for (let count = 1; count <= maxPages; count++) {
    const result = await load(page);
    if (result.page !== page && result.totalPages > 1)
      throw createApiServiceError('Conveyor returned an unexpected page.');
    rows.push(...result.rows);
    if (page >= result.totalPages) return rows;
    page =
      count === maxPages / 2
        ? Math.max(page + 1, result.totalPages - maxPages / 2 + 1)
        : page + 1;
  }
  warn('conveyor_poll_page_limit');
  return rows;
};
const pagination = {
  page: z.number().nullish(),
  total_pages: z.number().nullish()
};

const conveyorGroup = <Payload extends { id: string; occurredAt: string }>(d: {
  key: string;
  name: string;
  eventSchema: z.ZodType<Payload>;
  list: (
    client: ConveyorClient,
    since: number,
    warn: (message: string) => void
  ) => Promise<unknown[]>;
  toPayload: (row: unknown) => Payload | null;
}) =>
  triggerGroup(spec, { key: d.key, name: d.name, eventSchema: d.eventSchema })
    .routingMatchers(async ({ auth }) => [{ credential: seenEntryKey(auth.token) }])
    .polling({
      intervalSeconds: 900,
      pollEvents: async ctx => {
        const now = Date.now();
        if (ctx.input.state == null) {
          return { events: [], updatedState: { startedAt: now, since: now, seen: [] } };
        }
        const state = parseWithServiceError(
          stateSchema,
          ctx.input.state,
          'The saved Conveyor checkpoint is invalid.'
        );
        const floor = Math.max(state.startedAt, state.since - day);
        const seen = new Map(state.seen);
        const events: { idempotencyKey: string; payload: Payload }[] = [];
        const rows = await d.list(new ConveyorClient(ctx.auth), floor, message =>
          ctx.warn(message)
        );
        for (const row of rows) {
          const payload = d.toPayload(row);
          if (!payload) continue;
          const at = Date.parse(payload.occurredAt);
          if (!(at >= floor) || seen.has(payload.id)) continue;
          seen.set(payload.id, at);
          events.push({ idempotencyKey: payload.id, payload });
        }
        return {
          events,
          updatedState: {
            startedAt: state.startedAt,
            since: now,
            seen: [...seen].filter(([, at]) => at >= now - day)
          }
        };
      }
    })
    .build();

const accessSchema = z.object({
  id: z.string(),
  occurredAt: z.string(),
  email: z.string().nullable(),
  message: z.string().nullable(),
  status: z.string(),
  crmLink: z.string().nullable()
});
const accessRow = z.object({
  id: z.string().min(1),
  status: z.string(),
  created_at: text,
  requested_at: text,
  email: text,
  message: text,
  crm_link: text
});
const accessPage = z.object({ authorization_requests: z.array(z.unknown()), ...pagination });

export const accessRequestEvents = conveyorGroup({
  key: 'access_request_events',
  name: 'Access Request Events',
  eventSchema: accessSchema,
  list: (client, _since, warn) =>
    readPages(async page => {
      const result = parseWithServiceError(
        accessPage,
        await client.listAuthorizationRequests(page > 1 ? { page } : {}),
        'Conveyor returned an invalid access request list.'
      );
      return {
        rows: result.authorization_requests,
        page: result.page ?? page,
        totalPages: result.total_pages ?? 1
      };
    }, warn),
  toPayload: raw => {
    const row = accessRow.safeParse(raw);
    if (!row.success || row.data.status === 'initial') return null;
    const occurredAt = row.data.requested_at ?? row.data.created_at;
    if (!occurredAt) return null;
    return {
      id: row.data.id,
      occurredAt,
      email: row.data.email ?? null,
      message: row.data.message ?? null,
      status: row.data.status,
      crmLink: row.data.crm_link ?? null
    };
  }
});

const questionnaireSchema = z.object({
  id: z.string(),
  occurredAt: z.string(),
  name: z.string().nullable(),
  status: z.string().nullable(),
  domain: z.string().nullable(),
  questionCount: z.number().nullable(),
  dueAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  crmLink: z.string().nullable()
});
const questionnaireRow = z.object({
  id: z.string().min(1),
  created_at: text,
  completed_at: text,
  name: text,
  status: text,
  due_at: text,
  crm_link: text,
  is_test: z.boolean().nullish(),
  question_count: z.number().nullish(),
  connection: z.object({ domain: text }).nullish()
});
const questionnairePage = z.object({
  _embedded: z.object({ questionnaires: z.array(z.unknown()) }),
  ...pagination
});

const questionnaireGroup = (d: {
  key: string;
  name: string;
  filter: 'createdAtStart' | 'completedAtStart';
  time: 'created_at' | 'completed_at';
}) =>
  conveyorGroup({
    key: d.key,
    name: d.name,
    eventSchema: questionnaireSchema,
    list: (client, since, warn) =>
      readPages(async page => {
        const result = parseWithServiceError(
          questionnairePage,
          await client.listQuestionnaires({
            [d.filter]: new Date(since - day).toISOString().slice(0, 10),
            page,
            perPage: 100
          }),
          'Conveyor returned an invalid questionnaire list.'
        );
        return {
          rows: result._embedded.questionnaires,
          page: result.page ?? page,
          totalPages:
            result.total_pages ??
            (result._embedded.questionnaires.length < 100 ? page : page + 1)
        };
      }, warn),
    toPayload: raw => {
      const row = questionnaireRow.safeParse(raw);
      if (!row.success || row.data.is_test) return null;
      const occurredAt = row.data[d.time];
      if (!occurredAt) return null;
      return {
        id: row.data.id,
        occurredAt,
        name: row.data.name ?? null,
        status: row.data.status ?? null,
        domain: row.data.connection?.domain ?? null,
        questionCount: row.data.question_count ?? null,
        dueAt: row.data.due_at ?? null,
        completedAt: row.data.completed_at ?? null,
        crmLink: row.data.crm_link ?? null
      };
    }
  });

export const questionnaireCreatedEvents = questionnaireGroup({
  key: 'new_questionnaire_events',
  name: 'New Questionnaire Events',
  filter: 'createdAtStart',
  time: 'created_at'
});
export const questionnaireCompletedEvents = questionnaireGroup({
  key: 'completed_questionnaire_events',
  name: 'Completed Questionnaire Events',
  filter: 'completedAtStart',
  time: 'completed_at'
});

export const accessRequested = SlateTrigger.create(spec, {
  key: 'access_requested',
  name: 'Access Requested'
})
  .triggerGroup(accessRequestEvents)
  .input(accessSchema)
  .output(accessSchema)
  .eventAttributes(['status'])
  .matches(payload => accessSchema.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'access_request.created', id: input.id, output: input }))
  .build();

const questionnaireTrigger = (
  key: string,
  name: string,
  type: string,
  group: typeof questionnaireCreatedEvents
) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(group)
    .input(questionnaireSchema)
    .output(questionnaireSchema)
    .eventAttributes(['status', 'domain'])
    .matches(payload => questionnaireSchema.safeParse(payload).success)
    .map(async ({ input }) => ({ type, id: input.id, output: input }))
    .build();

export const questionnaireCreated = questionnaireTrigger(
  'questionnaire_created',
  'Questionnaire Created',
  'questionnaire.created',
  questionnaireCreatedEvents
);
export const questionnaireCompleted = questionnaireTrigger(
  'questionnaire_completed',
  'Questionnaire Completed',
  'questionnaire.completed',
  questionnaireCompletedEvents
);
