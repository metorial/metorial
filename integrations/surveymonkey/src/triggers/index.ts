import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { apiOrigin } from '../lib/http';
import { id } from '../lib/response';
import { spec } from '../spec';

const selectionSchema = z.object({
  surveyId: id.describe('Select a survey accessible to the connected SurveyMonkey account.')
});
const pageSize = 100;
const discoveryPages = 5;
const readsPerPoll = 5;
const second = 1000;
// Creation time is when the respondent started, so a response can first appear
// after that time has already been scanned.
const overlap = 60 * 60 * second;
const nativeTime = z.number().int().nonnegative().multipleOf(second);
const scanSchema = z
  .object({
    collectors: z
      .array(id)
      .min(1)
      .max(pageSize * discoveryPages),
    index: z.number().int().nonnegative(),
    start: z.number().int().nonnegative(),
    // At most one deferred right half per bisection level; 40 covers all
    // second-resolution windows representable by the ISO date schema.
    ends: z.array(nativeTime).min(1).max(40)
  })
  .refine(
    value =>
      value.index < value.collectors.length &&
      new Set(value.collectors).size === value.collectors.length &&
      value.ends.every((end, i) => end > (i === 0 ? value.start : value.ends[i - 1]!))
  );
const stateSchema = z
  .object({
    surveyId: id,
    origin: z.url(),
    since: z.iso.datetime(),
    startedAt: z.iso.datetime().optional(),
    // Old B08 page cursors used pending.scan. Ignore those offsets and replay
    // the whole pending window from its original checkpoint.
    pending: z
      .object({ end: z.iso.datetime(), collectorScan: scanSchema.optional() })
      .optional()
  })
  .refine(({ since, pending }) => {
    const start = Date.parse(since);
    if (!Number.isFinite(start) || start < 0) return false;
    if (!pending) return true;
    const end = Date.parse(pending.end);
    if (!nativeTime.safeParse(end).success || end <= start) return false;
    const scan = pending.collectorScan;
    return !scan || (scan.start >= start - overlap && scan.ends.at(-1) === end);
  });
const type = 'response.created';
const occurredAt = z.iso.datetime({ offset: true });
const eventSchema = z.object({
  type: z.literal(type),
  surveyId: id,
  responseId: id,
  collectorId: id.optional(),
  status: z.string().optional(),
  createdAt: occurredAt,
  modifiedAt: occurredAt.optional()
});
const outputSchema = eventSchema.omit({ type: true });
const key = (event: z.infer<typeof eventSchema>) =>
  JSON.stringify([type, event.surveyId, event.responseId]);
// SurveyMonkey's filters accept second-resolution UTC timestamps without an offset.
const filterDate = (time: number) => new Date(time).toISOString().slice(0, 19);
const floorToSecond = (time: number) => Math.floor(time / second) * second;

async function discoverCollectors(client: Client, surveyId: string): Promise<string[]> {
  const ids = new Set<string>();
  let total: number | undefined;
  for (let page = 1; page <= discoveryPages; page++) {
    const result = await client.listCollectors(surveyId, {
      page,
      perPage: pageSize,
      sortBy: 'id',
      sortOrder: 'ASC'
    });
    if (result.total > pageSize * discoveryPages)
      throw createApiServiceError(
        'SurveyMonkey polling supports up to 500 collectors per survey.'
      );
    if (total !== undefined && result.total !== total)
      throw createApiServiceError(
        'SurveyMonkey collectors changed during discovery. Try again.'
      );
    total = result.total;
    for (const collector of result.data) {
      if (
        ids.has(collector.id) ||
        (collector.survey_id !== undefined && collector.survey_id !== surveyId)
      )
        throw createApiServiceError(
          'SurveyMonkey returned inconsistent collectors for this survey.'
        );
      ids.add(collector.id);
    }
    if (result.nextPage === undefined) {
      if (ids.size !== total)
        throw createApiServiceError('SurveyMonkey returned an incomplete collector list.');
      return [...ids];
    }
  }
  throw createApiServiceError(
    'SurveyMonkey polling supports up to 500 collectors per survey.'
  );
}

export const surveyResponses = triggerGroup(spec, {
  key: 'survey_responses',
  name: 'Survey Responses',
  eventSchema,
  selectionSchema
})
  .selectionOptions({
    surveyId: {
      async list(ctx) {
        const page =
          ctx.input.pageToken === null
            ? 1
            : parseWithServiceError(
                z.number().int().min(2),
                ctx.input.pageToken,
                'Invalid SurveyMonkey surveys page.'
              );
        const result = await new Client(ctx.auth).listSurveys({
          page,
          perPage: 100,
          title: ctx.input.query ?? undefined
        });
        return {
          options: result.data.map(survey => ({
            value: survey.id,
            label: survey.title || survey.id
          })),
          nextPageToken: result.nextPage ?? null
        };
      }
    }
  })
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      const { surveyId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a SurveyMonkey survey.'
      );
      const client = new Client(ctx.auth);
      const { origin } = client;
      if (ctx.input.state == null) {
        const since = new Date(Date.now()).toISOString();
        const collectors = await discoverCollectors(client, surveyId);
        const first = collectors[0];
        // Survey discovery alone does not establish responses_read. An empty
        // survey can still prove that grant using its ID-only response list.
        if (first === undefined) await client.listResponses(surveyId);
        else await client.listCollectorResponses(first, { page: 1, perPage: 1 });
        return { events: [], updatedState: { surveyId, origin, since, startedAt: since } };
      }
      const state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'Invalid SurveyMonkey polling state.'
      );
      if (state.surveyId !== surveyId || state.origin !== origin)
        throw createApiServiceError(
          'The SurveyMonkey polling state belongs to another survey or datacenter.'
        );
      const start = Date.parse(state.since);
      const end =
        state.pending?.end ?? new Date(floorToSecond(Date.now() - 120_000)).toISOString();
      const until = Date.parse(end);
      if (until <= start) return { events: [] };
      const startedAt = state.startedAt ?? state.since;
      const lower = Math.max(Date.parse(startedAt), start - overlap);
      const scan = state.pending?.collectorScan;
      let collectors = scan?.collectors ?? (await discoverCollectors(client, surveyId));
      let index = scan?.index ?? 0;
      let windowStart = scan?.start ?? lower;
      let ends = scan?.ends ?? [until];
      const events = new Map<
        string,
        { payload: z.infer<typeof eventSchema>; idempotencyKey: string }
      >();
      for (
        let remaining = readsPerPoll;
        remaining > 0 && index < collectors.length;
        remaining--
      ) {
        const collectorId = collectors[index]!;
        const windowEnd = ends[0]!;
        let result: Awaited<ReturnType<Client['listCollectorResponses']>>;
        try {
          result = await client.listCollectorResponses(collectorId, {
            page: 1,
            perPage: pageSize,
            // The provider lower bound is exclusive; apply [start, end) locally.
            startCreatedAt: filterDate(floorToSecond(windowStart) - second),
            endCreatedAt: filterDate(windowEnd)
          });
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
          const current = await discoverCollectors(client, surveyId);
          if (current.includes(collectorId)) throw error;
          // A collector absent from a successful survey list is no longer
          // discoverable. A 404 for a still-listed collector is not absence.
          collectors = current;
          index = 0;
          windowStart = lower;
          ends = [until];
          break;
        }
        // The only available response sort is mutable (date_modified). If
        // this collector's filtered total exceeds one page, split by creation
        // time without emitting any rows from the incomplete page.
        if (result.nextPage !== undefined || result.total > result.per_page) {
          const middle = floorToSecond((floorToSecond(windowStart) + windowEnd) / 2);
          if (middle <= windowStart)
            throw createApiServiceError(
              `SurveyMonkey returned more than one page for collector ${collectorId} in the creation second ${filterDate(floorToSecond(windowStart))} UTC. Polling cannot safely advance past it.`
            );
          ends.unshift(middle);
          continue;
        }
        if (result.data.length !== result.total)
          throw createApiServiceError('SurveyMonkey returned an incomplete response window.');
        for (const listed of result.data) {
          // List rows may carry only the response reference.
          const response =
            listed.date_created === undefined
              ? await client.getCollectorResponse(collectorId, listed.id)
              : listed;
          if (
            (response.survey_id !== undefined && response.survey_id !== surveyId) ||
            (response.collector_id !== undefined && response.collector_id !== collectorId)
          )
            throw createApiServiceError(
              'SurveyMonkey returned a response for another survey or collector.'
            );
          const createdAt = parseWithServiceError(
            occurredAt,
            response.date_created,
            'SurveyMonkey returned an invalid response creation time.'
          );
          const time = Date.parse(createdAt);
          if (time < windowStart || time >= windowEnd) continue;
          const payload = parseWithServiceError(
            eventSchema,
            {
              type,
              surveyId,
              responseId: response.id,
              collectorId,
              status: response.response_status,
              createdAt,
              modifiedAt: response.date_modified
            },
            'SurveyMonkey returned invalid response metadata.'
          );
          const idempotencyKey = key(payload);
          events.set(idempotencyKey, { payload, idempotencyKey });
        }
        ends.shift();
        windowStart = windowEnd;
        if (!ends.length) {
          index++;
          windowStart = lower;
          ends = [until];
        }
      }
      return {
        events: [...events.values()],
        updatedState:
          index === collectors.length
            ? { surveyId, origin, since: end, startedAt }
            : {
                ...state,
                pending: {
                  end,
                  collectorScan: { collectors, index, start: windowStart, ends }
                }
              }
      };
    }
  })
  .routingMatchers(async ctx => [
    {
      origin: apiOrigin(ctx.auth.accessUrl),
      credentialFingerprint: createHash('sha256')
        .update('surveymonkey:survey-responses:')
        .update(ctx.auth.token)
        .digest('hex')
    }
  ])
  .build();

export const responseCreated = SlateTrigger.create(spec, {
  key: 'response_created',
  name: 'Response Created',
  description: 'Detect a newly created response, including responses that are still partial.'
})
  .triggerGroup(surveyResponses)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['surveyId', 'responseId', 'collectorId', 'status'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { type, ...output } }) => ({
    type,
    id: key({ type, ...output }),
    output
  }))
  .build();
