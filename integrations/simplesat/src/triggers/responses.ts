import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const maxSpanMs = 21_600_000;
const pageSize = 100;
const maxReads = 6;
const stateSchema = z.object({
  from: z.number().int().nonnegative(),
  spanMs: z.number().int().min(1).max(maxSpanMs).optional()
});
const id = z.number().int().positive();
const timestamp = z.iso.datetime({ offset: true });
const responseSchema = z.object({
  id,
  created: timestamp,
  modified: timestamp,
  survey: z.object({ id, name: z.string() }),
  answers: z.array(z.looseObject({ id, question: z.looseObject({ id, text: z.string() }) }))
});
const outputSchema = z.object({
  responseId: id,
  surveyId: id,
  surveyName: z.string(),
  created: timestamp,
  modified: timestamp,
  answers: responseSchema.shape.answers
});
const eventSchema = outputSchema.extend({
  type: z.enum(['response.received', 'response.updated'])
});
type Event = z.infer<typeof eventSchema>;
const eventId = (event: Event) =>
  event.type === 'response.received'
    ? `response:${event.responseId}`
    : `response:${event.responseId}:${event.modified}`;

const hasMore = (nextLink: string | null, count: number, returned: number) => {
  if (!Number.isSafeInteger(count) || count < returned || returned > pageSize) {
    throw createApiServiceError('Simplesat returned an invalid response search count.');
  }
  if (nextLink === null) {
    if (count !== returned) {
      throw createApiServiceError('Simplesat returned an incomplete response search page.');
    }
    return false;
  }
  const next = URL.canParse(nextLink) ? new URL(nextLink) : null;
  if (
    !next ||
    next.origin !== 'https://api.simplesat.io' ||
    next.pathname.replace(/\/$/, '') !== '/api/v1/responses/search' ||
    next.searchParams.get('page') !== '2'
  ) {
    throw createApiServiceError('Simplesat returned an invalid response search next page.');
  }
  return true;
};

export const responseEvents = triggerGroup(spec, {
  key: 'responses',
  name: 'Survey Response Events',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      if (ctx.input.state == null) return { events: [], updatedState: { from: Date.now() } };
      const state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'Invalid Simplesat polling state.'
      );
      const availableUntil = Date.now() - 300_000;
      let { from } = state;
      let spanMs = state.spanMs ?? maxSpanMs;
      if (availableUntil <= from) return { events: [] };
      const client = new Client(ctx.auth);
      const events = new Map<string, Event>();
      // Numbered pages can shift as responses are deleted or move to another
      // modified window. Query page one for each stream and split dense windows.
      let reads = 0;
      while (reads + 1 < maxReads && from < availableUntil) {
        const until = Math.min(availableUntil, from + spanMs);
        const start = new Date(Math.max(0, from - 1)).toISOString();
        const end = new Date(until + 1).toISOString();
        const created = await client.searchResponses({
          page: 1,
          pageSize,
          startDate: start,
          endDate: end
        });
        reads++;
        const modified = hasMore(created.next, created.count, created.results.length)
          ? null
          : await client.searchResponses({
              page: 1,
              pageSize,
              modifiedStartDate: start,
              modifiedEndDate: end
            });
        if (modified) reads++;
        if (!modified || hasMore(modified.next, modified.count, modified.results.length)) {
          if (until - from === 1) {
            ctx.warn({
              message:
                'A single millisecond contains more responses than Simplesat can return on one page.',
              reason: 'simplesat_response_window_too_dense'
            });
            spanMs = 1;
            break;
          }
          spanMs = Math.floor((until - from) / 2);
          continue;
        }
        for (const [stream, rows] of [
          ['created', created.results],
          ['modified', modified.results]
        ] as const) {
          for (const row of rows) {
            const response = parseWithServiceError(
              responseSchema,
              row,
              'Invalid Simplesat survey response.'
            );
            const time = Date.parse(response[stream]);
            if (time <= from || time > until) continue;
            if (stream === 'modified' && time <= Date.parse(response.created)) continue;
            const event: Event = {
              type: stream === 'created' ? 'response.received' : 'response.updated',
              responseId: response.id,
              surveyId: response.survey.id,
              surveyName: response.survey.name,
              created: response.created,
              modified: response.modified,
              answers: response.answers
            };
            events.set(eventId(event), event);
          }
        }
        from = until;
        if (Math.max(created.results.length, modified.results.length) <= pageSize / 4) {
          spanMs = Math.min(maxSpanMs, spanMs * 2);
        }
      }
      return {
        events: [...events].map(([idempotencyKey, payload]) => ({ payload, idempotencyKey })),
        updatedState: { from, spanMs }
      };
    }
  })
  // The token-scoped search feeds only the polling instance that ran it.
  .routingMatchers(async () => [])
  .build();

const responseTrigger = (
  key: string,
  name: string,
  description: string,
  type: Event['type']
) =>
  SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(responseEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['responseId', 'surveyId'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return event.success && event.data.type === type;
    })
    .map(async ({ input }) => {
      const { type, ...output } = input;
      return { type, id: eventId(input), output };
    })
    .build();

export const responseReceived = responseTrigger(
  'response_received',
  'Survey Response Received',
  'Runs when Simplesat records a new survey response.',
  'response.received'
);
export const responseUpdated = responseTrigger(
  'response_updated',
  'Survey Response Updated',
  'Runs when polling observes a later revision of a survey response.',
  'response.updated'
);
