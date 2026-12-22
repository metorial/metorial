import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const day = 24 * 60 * 60_000;
const completedStatus = 7;
const requestsPerPoll = 40;
const maxInterviewPages = 10;
const id = z.union([z.string().min(1), z.number()]).transform(String);
const candidate = z
  .object({
    id,
    email: z.string().nullish(),
    full_name: z.string().nullish(),
    status: z.coerce.number().nullish(),
    score: z.coerce.number().nullish(),
    percentage_score: z.coerce.number().nullish(),
    attempt_endtime: z.string().nullish(),
    report_url: z.string().nullish()
  })
  .passthrough();
const interview = z
  .object({
    id,
    title: z.string().nullish(),
    status: z.string().nullish(),
    ended_at: z.string().nullish(),
    report_url: z.string().nullish(),
    feedback: z.string().nullish(),
    thumbs_up: z.coerce.number().nullish(),
    candidate: z.record(z.string(), z.unknown()).nullish()
  })
  .passthrough();
const eventSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('test'), testId: z.string(), record: candidate }),
  z.object({ kind: z.literal('interview'), record: interview })
]);
const checkpoint = z.object({
  baseline: z.number(),
  testsSince: z.number(),
  interviewsSince: z.number(),
  cursor: z
    .object({ startedAt: z.number(), test: z.number(), candidate: z.number() })
    .nullable(),
  seen: z.array(z.tuple([z.string(), z.number()]))
});

const apiDate = (time: number) => new Date(time).toISOString().replace(/\.\d{3}Z$/, '+0000');

export const hiringEvents = triggerGroup(spec, {
  key: 'hiring_events',
  name: 'Test and Interview Results',
  eventSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const now = Date.now();
      if (ctx.input.state == null)
        return {
          events: [],
          updatedState: {
            baseline: now,
            testsSince: now,
            interviewsSince: now,
            cursor: null,
            seen: []
          }
        };
      const state = parseWithServiceError(
        checkpoint,
        ctx.input.state,
        'The saved HackerRank checkpoint is invalid.'
      );
      const client = new Client(ctx.auth);
      const seen = new Map(state.seen);
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      const emit = (key: string, at: number, payload: z.infer<typeof eventSchema>) => {
        if (seen.has(key)) return;
        seen.set(key, at);
        events.push({ payload, idempotencyKey: key });
      };

      let interviewsSince = now;
      const interviewsFrom = Math.max(state.baseline, state.interviewsSince - day);
      for (let page = 0; page < maxInterviewPages; page++) {
        const response = await client.listInterviews({
          limit: 100,
          offset: page * 100,
          ended_at: `${apiDate(interviewsFrom)}..${apiDate(now)}`,
          order_by: 'ended_at',
          order_dir: 'asc'
        });
        const rows = parseWithServiceError(
          z.array(interview),
          response.data,
          'HackerRank returned an invalid interview list.'
        );
        for (const record of rows) {
          const at = Date.parse(record.ended_at ?? '');
          // The pad link lets its holder into the room, and the result URL is a callback.
          const { url: _, result_url: __, ...safe } = record;
          if (at >= interviewsFrom)
            emit(`interview:${record.id}`, at, { kind: 'interview', record: safe });
        }
        if (rows.length < 100) break;
        // The extra day cancels the overlap, so a full window resumes where it stopped.
        if (page === maxInterviewPages - 1) {
          const lastAt = Date.parse(rows[rows.length - 1]!.ended_at ?? '');
          interviewsSince = lastAt ? lastAt + day : now;
        }
      }

      // Candidates can only be listed per test, so one full pass may span several polls.
      const cursor = state.cursor ?? { startedAt: now, test: 0, candidate: 0 };
      const testsFrom = Math.max(state.baseline, state.testsSince - day);
      let { test, candidate: offset } = cursor;
      let requests = 0;
      let complete = false;
      while (!complete && requests < requestsPerPoll) {
        const tests = await client.listTests({ limit: 100, offset: test });
        requests++;
        const ids = parseWithServiceError(
          z.array(z.object({ id })),
          tests.data,
          'HackerRank returned an invalid test list.'
        );
        if (!ids.length) complete = true;
        for (const item of ids) {
          let finished = false;
          while (!finished && requests < requestsPerPoll) {
            const response = await client.listCandidates(item.id, { limit: 100, offset });
            requests++;
            const rows = parseWithServiceError(
              z.array(candidate),
              response.data,
              'HackerRank returned an invalid candidate list.'
            );
            for (const record of rows) {
              const at = Date.parse(record.attempt_endtime ?? '');
              if (record.status === completedStatus && at >= testsFrom)
                emit(`test:${item.id}:${record.id}`, at, {
                  kind: 'test',
                  testId: item.id,
                  record
                });
            }
            offset += rows.length;
            finished = rows.length < 100;
          }
          if (!finished) break;
          offset = 0;
          test++;
        }
      }

      const testsSince = complete ? cursor.startedAt : state.testsSince;
      const floor = Math.min(testsSince, interviewsSince) - day;
      return {
        events,
        updatedState: {
          baseline: state.baseline,
          testsSince,
          interviewsSince,
          cursor: complete ? null : { startedAt: cursor.startedAt, test, candidate: offset },
          seen: [...seen].filter(([, at]) => at >= floor)
        }
      };
    }
  })
  .build();

export const testCompleted = SlateTrigger.create(spec, {
  key: 'test_completed',
  name: 'Candidate Completed Test',
  description: 'A candidate finished a test and the report is ready.'
})
  .triggerGroup(hiringEvents)
  .input(eventSchema)
  .output(
    z.object({
      testId: z.string(),
      candidateId: z.string(),
      email: z.string().optional(),
      fullName: z.string().optional(),
      score: z.number().optional(),
      percentageScore: z.number().optional(),
      completedAt: z.string().optional(),
      reportUrl: z.string().optional()
    })
  )
  .eventAttributes(['testId', 'candidateId'])
  .matches(payload => eventSchema.safeParse(payload).data?.kind === 'test')
  .map(async ({ input }) => {
    const { testId, record } = input as Extract<z.infer<typeof eventSchema>, { kind: 'test' }>;
    return {
      type: 'test.completed',
      id: `${testId}:${record.id}`,
      output: {
        testId,
        candidateId: record.id,
        email: record.email ?? undefined,
        fullName: record.full_name ?? undefined,
        score: record.score ?? undefined,
        percentageScore: record.percentage_score ?? undefined,
        completedAt: record.attempt_endtime ?? undefined,
        reportUrl: record.report_url ?? undefined
      }
    };
  })
  .build();

export const interviewEnded = SlateTrigger.create(spec, {
  key: 'interview_ended',
  name: 'Interview Ended'
})
  .triggerGroup(hiringEvents)
  .input(eventSchema)
  .output(
    z.object({
      interviewId: z.string(),
      title: z.string().optional(),
      endedAt: z.string().optional(),
      reportUrl: z.string().optional(),
      feedback: z.string().optional(),
      thumbsUp: z.number().optional(),
      candidate: z.record(z.string(), z.unknown()).optional()
    })
  )
  .eventAttributes(['interviewId'])
  .matches(payload => eventSchema.safeParse(payload).data?.kind === 'interview')
  .map(async ({ input }) => {
    const { record } = input as Extract<z.infer<typeof eventSchema>, { kind: 'interview' }>;
    return {
      type: 'interview.ended',
      id: record.id,
      output: {
        interviewId: record.id,
        title: record.title ?? undefined,
        endedAt: record.ended_at ?? undefined,
        reportUrl: record.report_url ?? undefined,
        feedback: record.feedback ?? undefined,
        thumbsUp: record.thumbs_up ?? undefined,
        candidate: record.candidate ?? undefined
      }
    };
  })
  .build();
