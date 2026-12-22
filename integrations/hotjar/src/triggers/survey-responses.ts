import { createHash } from 'node:crypto';
import { parseWithServiceError, rememberPageToken, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { hotjarServiceError } from '../lib/errors';
import { spec } from '../spec';

let selection = z.object({
  siteId: z
    .string()
    .regex(/^[0-9]+$/)
    .describe('Site ID from the Hotjar Surveys page.'),
  surveyId: z
    .string()
    .regex(/^survey_[A-Za-z0-9_-]+$/)
    .describe('Survey ID returned by List Surveys.')
});
let response = z.object({
  id: z.string().min(1),
  created_time: z.iso.datetime({ offset: true }),
  is_complete: z.boolean()
});
let page = z.object({
  results: z.array(response).max(100),
  next_cursor: z.string().min(1).max(4096).nullable()
});
let checkpoint = z.object({
  source: z.string(),
  through: z.int().nonnegative(),
  pending: z
    .object({
      until: z.int().nonnegative(),
      cursor: z.string().min(1).max(4096),
      previousTime: z.int().nonnegative(),
      recentCursors: z.array(z.string().min(1).max(4096)).max(8)
    })
    .optional()
});
let output = selection.extend({
  responseId: z.string().min(1),
  createdAt: z.iso.datetime({ offset: true }),
  isComplete: z.boolean()
});
let event = output.extend({ kind: z.literal('survey_response.created') });
let credentialId = (clientId: string) => createHash('sha256').update(clientId).digest('hex');
let eventId = (value: z.infer<typeof output>) =>
  JSON.stringify([value.siteId, value.surveyId, value.responseId]);

export let surveyResponseEvents = triggerGroup(spec, {
  key: 'survey_response_events',
  name: 'Survey Response Events',
  description: 'Watch for new responses to a Hotjar survey.',
  selectionSchema: selection,
  eventSchema: event
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let watched = parseWithServiceError(
        selection,
        ctx.input.selection,
        'Select a Hotjar site and survey.'
      );
      let source = JSON.stringify([watched.siteId, watched.surveyId]);
      let client = new Client(ctx.auth);
      let now = Date.now();
      if (ctx.input.state === null) {
        await client.getSurvey(watched.siteId, watched.surveyId);
        return { events: [], updatedState: { source, through: now } };
      }

      let {
        through,
        pending,
        source: savedSource
      } = parseWithServiceError(
        checkpoint,
        ctx.input.state,
        'Invalid Hotjar survey polling checkpoint.'
      );
      if (savedSource !== source || (pending && pending.until <= through)) {
        throw hotjarServiceError(
          'Hotjar polling checkpoint does not match the selected survey.'
        );
      }

      // Allow recent responses to become queryable before closing their window.
      let until = pending?.until ?? now - 15 * 60_000;
      if (until <= through) return { events: [] };
      let cursor = pending?.cursor;
      let previousTime = pending?.previousTime ?? Number.MAX_SAFE_INTEGER;
      let recent = new Set(pending?.recentCursors);
      let events = new Map<
        string,
        { payload: z.infer<typeof event>; idempotencyKey: string }
      >();

      // The API is descending by creation time and has no date filter.
      for (let count = 0; count < 4; count++) {
        let result = parseWithServiceError(
          page,
          await client.listSurveyResponses(watched.siteId, watched.surveyId, {
            limit: 100,
            cursor
          }),
          'Hotjar returned an invalid survey response page.'
        );
        for (let row of result.results) {
          let time = Date.parse(row.created_time);
          if (!Number.isFinite(time) || time > previousTime) {
            throw hotjarServiceError(
              'Hotjar survey responses are not in creation-time order.'
            );
          }
          previousTime = time;
          if (time <= through) {
            return { events: [...events.values()], updatedState: { source, through: until } };
          }
          if (time > until) continue;
          let payload = {
            ...watched,
            kind: 'survey_response.created' as const,
            responseId: row.id,
            createdAt: row.created_time,
            isComplete: row.is_complete
          };
          let idempotencyKey = eventId(payload);
          events.set(idempotencyKey, { payload, idempotencyKey });
        }
        if (!result.next_cursor) {
          return { events: [...events.values()], updatedState: { source, through: until } };
        }
        if (!rememberPageToken(recent, result.next_cursor)) {
          throw hotjarServiceError('Hotjar repeated a survey response cursor.');
        }
        cursor = result.next_cursor;
      }
      return {
        events: [...events.values()],
        updatedState: {
          source,
          through,
          pending: { until, cursor, previousTime, recentCursors: [...recent].slice(-8) }
        }
      };
    }
  })
  .routingMatchers(async ctx => [{ credentialId: credentialId(ctx.auth.clientId) }])
  .build();

export let surveyResponseCreated = SlateTrigger.create(spec, {
  key: 'survey_response_created',
  name: 'Survey Response Created',
  description: 'A new response was created for the selected Hotjar survey.'
})
  .triggerGroup(surveyResponseEvents)
  .input(event)
  .output(output)
  .eventAttributes(['siteId', 'surveyId', 'isComplete'])
  .matches(value => event.safeParse(value).success)
  .map(async ({ input: { kind, ...value } }) => ({
    type: kind,
    id: eventId(value),
    output: value
  }))
  .build();
