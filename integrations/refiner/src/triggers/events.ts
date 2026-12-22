import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { RefinerClient } from '../lib/client';
import { spec } from '../spec';

const DAY = 86_400_000;
const SETTLE_DELAY = 120_000;
const pagesPerPoll = 4;
export const MAX_COMPLETED_RESPONSES = 8192;
const date = z.iso.datetime();
const responseId = z.string().regex(/^[A-Za-z0-9-]{1,64}$/);
const apiTime = (time: number) => new Date(time).toISOString().slice(0, 19).replace('T', ' ');
const nowOnSecond = () => Math.floor(Date.now() / 1000) * 1000;
const projectIdSchema = z.object({ project_uuid: z.string().min(1) });
const getProjectId = async (client: RefinerClient) =>
  parseWithServiceError(
    projectIdSchema,
    await client.getCurrentProject(),
    'Refiner did not return a valid environment ID.'
  ).project_uuid;

const response = z
  .object({
    uuid: responseId,
    completed_at: date,
    last_data_reception_at: date,
    form: z.object({ uuid: z.string().min(1), name: z.string().nullish() }).passthrough(),
    contact: z
      .object({ uuid: z.string().min(1) })
      .passthrough()
      .nullish(),
    data: z.record(z.string(), z.unknown())
  })
  .passthrough();
const page = z.object({
  items: z.array(response),
  pagination: z.object({
    next_page_cursor: z.string().min(1).nullish(),
    current_page: z.number().int().nonnegative().optional(),
    last_page: z.number().int().nonnegative().optional()
  })
});
const epochMillis = z.number().int().nonnegative().max(8_640_000_000_000_000);
const checkpointTime = epochMillis.multipleOf(1000);
const checkpoint = z
  .object({
    projectId: z.string().min(1),
    activatedAt: epochMillis,
    from: checkpointTime,
    completedResponseIds: z.array(responseId).max(MAX_COMPLETED_RESPONSES),
    window: z
      .object({
        until: checkpointTime,
        cursor: z.string().min(1),
        lastCursors: z.array(z.string().min(1)).max(32)
      })
      .optional()
  })
  .refine(
    state =>
      Math.floor(state.activatedAt / 1000) * 1000 <= state.from &&
      (!state.window ||
        (state.window.until > state.from && state.window.until - state.from <= DAY))
  );
const eventSchema = z.object({
  id: z.string(),
  type: z.enum(['response.completed', 'response.updated']),
  projectId: z.string(),
  occurredAt: date,
  response
});

export const surveyResponses = triggerGroup(spec, {
  key: 'survey_responses',
  name: 'Survey Responses',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const client = new RefinerClient({ token: ctx.auth.token });
      const projectId = await getProjectId(client);
      if (ctx.input.state === null) {
        // Establish a baseline; subscriptions don't emit historical responses.
        const activatedAt = Date.now();
        return {
          events: [],
          updatedState: {
            projectId,
            activatedAt,
            from: Math.floor(activatedAt / 1000) * 1000,
            completedResponseIds: []
          }
        };
      }
      const state = parseWithServiceError(
        checkpoint,
        ctx.input.state,
        'The Refiner polling checkpoint is missing valid completion history. Re-enable the trigger to start a new subscription.'
      );
      if (state.projectId !== projectId)
        throw createApiServiceError(
          'The Refiner polling checkpoint belongs to a different environment.'
        );
      const { from, activatedAt } = state;
      const until = state.window?.until ?? Math.min(from + DAY, nowOnSecond() - SETTLE_DELAY);
      if (until <= from) return { events: [] };
      let cursor = state.window?.cursor;
      const lastCursors = [...(state.window?.lastCursors ?? [])];
      const completedResponseIds = new Set(state.completedResponseIds);
      const snapshot = () => ({
        projectId,
        activatedAt,
        completedResponseIds: [...completedResponseIds]
      });
      const events = new Map<
        string,
        { payload: z.infer<typeof eventSchema>; idempotencyKey: string }
      >();

      for (let i = 0; i < pagesPerPoll; i++) {
        // The API documents inclusive start, exclusive end and cursor pagination.
        // A resumed request reuses the same immutable query bounds and cursor.
        const batch = parseWithServiceError(
          page,
          await client.listResponses({
            include: 'completed',
            dateRangeStart: apiTime(from),
            dateRangeEnd: apiTime(until),
            pageLength: 100,
            pageCursor: cursor
          }),
          'Refiner returned an invalid completed-response page.'
        );
        for (const item of batch.items) {
          const received = Date.parse(item.last_data_reception_at);
          const completed = Date.parse(item.completed_at);
          if (received < from || received >= until) continue;
          const add = (type: z.infer<typeof eventSchema>['type'], occurredAt: string) => {
            const id =
              type === 'response.completed'
                ? `${projectId}:${type}:${item.uuid}`
                : `${projectId}:${type}:${item.uuid}:${occurredAt}`;
            events.set(id, {
              idempotencyKey: id,
              payload: { id, type, projectId, occurredAt, response: item }
            });
          };
          // A later answer revision can be the first time we learn of a
          // completion from an earlier window. Keep exact durable history so
          // observing it again after runtime dedup expiry still cannot replay it.
          if (completed >= activatedAt && !completedResponseIds.has(item.uuid)) {
            completedResponseIds.add(item.uuid);
            // Bounded history: forget the oldest ID instead of halting the poll.
            if (completedResponseIds.size > MAX_COMPLETED_RESPONSES) {
              completedResponseIds.delete(completedResponseIds.values().next().value!);
            }
            add('response.completed', item.completed_at);
          }
          if (received > completed) add('response.updated', item.last_data_reception_at);
        }

        const { next_page_cursor: next, current_page, last_page } = batch.pagination;
        if (!next) {
          if (
            current_page !== undefined &&
            last_page !== undefined &&
            current_page < last_page
          )
            throw createApiServiceError(
              'Refiner omitted the cursor for the next response page.'
            );
          return {
            events: [...events.values()],
            updatedState: { ...snapshot(), from: until }
          };
        }
        if (next === cursor || lastCursors.includes(next))
          throw createApiServiceError('Refiner repeated a response page cursor.');
        lastCursors.push(next);
        if (lastCursors.length > 32) lastCursors.shift();
        cursor = next;
      }
      return {
        events: [...events.values()],
        updatedState: { ...snapshot(), from, window: { until, cursor, lastCursors } }
      };
    }
  })
  .routingMatchers(async ctx => [
    {
      projectId: await getProjectId(new RefinerClient({ token: ctx.auth.token }))
    }
  ])
  .build();

const outputSchema = z.object({
  responseId: z.string(),
  projectId: z.string(),
  surveyId: z.string(),
  contactId: z.string().nullable(),
  occurredAt: date,
  response
});
export const responseTriggers = (
  [
    ['response_completed', 'Survey Response Completed', 'response.completed'],
    ['response_updated', 'Survey Response Updated', 'response.updated']
  ] as const
).map(([key, name, type]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(surveyResponses)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['responseId', 'surveyId', 'contactId'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return event.success && event.data.type === type;
    })
    .map(async ctx => ({
      type,
      id: ctx.input.id,
      output: {
        responseId: ctx.input.response.uuid,
        projectId: ctx.input.projectId,
        surveyId: ctx.input.response.form.uuid,
        contactId: ctx.input.response.contact?.uuid ?? null,
        occurredAt: ctx.input.occurredAt,
        response: ctx.input.response
      }
    }))
    .build()
);
