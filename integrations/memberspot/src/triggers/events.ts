import { createHash } from 'node:crypto';
import {
  assertNewPageToken,
  createApiServiceError,
  getUpstreamErrorStatus,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';
import { runMemberspotPollRequest } from './poll-rate-limit';

const pageLength = 100;
// Larger schools are read over several polls, resuming at the saved cursor.
const pageLimit = 50;
const maxTracked = 20_000;
const lookback = 60 * 60 * 1000;
const date = z.iso.datetime({ offset: true });
const id = z.string().min(1).max(256);
const failure = (reason: string, message: string) =>
  createApiServiceError(message, { reason: `memberspot_poll_${reason}` });
const source = (token: string) => ({
  account: createHash('sha256').update('memberspot:poll:').update(token).digest('hex')
});
const route = async ({ auth }: { auth: { token: string } }) => [source(auth.token)];
const identity = (parts: string[]) => JSON.stringify(parts);
const recent = (at: string, from: number, now: number) => {
  const timestamp = Date.parse(at);
  return timestamp >= from && timestamp <= now;
};
const sweepState = z.object({
  cursor: z.string().min(1),
  from: z.number().int(),
  startedAt: z.number().int()
});
const recentState = z.object({
  source: z.string(),
  activatedAt: z.number().int(),
  lastSweepAt: z.number().int(),
  sweep: sweepState.optional()
});

// A sweep covers everything since shortly before the previous one began, never before activation.
function resume(state: unknown, source: string, now: number) {
  const parsed = recentState.safeParse(state);
  const saved = parsed.success && parsed.data.source === source ? parsed.data : undefined;
  if (!saved) return { baseline: { source, activatedAt: now, lastSweepAt: now } };
  const { activatedAt, lastSweepAt, sweep } = saved;
  const from = sweep?.from ?? Math.max(activatedAt, lastSweepAt - lookback);
  const startedAt = sweep?.startedAt ?? now;
  return {
    from,
    cursor: sweep?.cursor,
    next: (cursor: string | undefined, lost?: boolean) =>
      // A lost cursor restarts the same window from the first page.
      lost
        ? { source, activatedAt, lastSweepAt: from + lookback }
        : cursor
          ? { source, activatedAt, lastSweepAt, sweep: { cursor, from, startedAt } }
          : { source, activatedAt, lastSweepAt: startedAt }
  };
}

async function scan<T>(
  account: string,
  row: z.ZodType<T>,
  fetchPage: (cursor?: string) => Promise<unknown>,
  key: (value: T) => string,
  start?: string
) {
  const schema = z.object({
    data: z.array(row).max(pageLength),
    nextPage: z.string().min(1).nullish(),
    next_page: z.string().min(1).nullish()
  });
  const rows = new Map<string, T>();
  const cursors = new Set<string>(start ? [start] : []);
  let cursor = start;
  for (let count = 0; count < pageLimit; count++) {
    let response: unknown;
    try {
      response = await runMemberspotPollRequest(account, () => fetchPage(cursor));
    } catch (error) {
      // A saved cursor whose record was deleted must not block later polls.
      const status = getUpstreamErrorStatus(error);
      if (count > 0 || !start || (status !== 400 && status !== 404)) throw error;
      return { rows: [], cursor: undefined, lost: true };
    }
    const result = schema.safeParse(response);
    if (!result.success)
      throw failure('invalid_response', 'Memberspot returned an invalid results page.');
    for (const value of result.data.data) {
      const identifier = key(value);
      if (rows.has(identifier))
        throw failure(
          'duplicate_row',
          'Memberspot returned a repeated row during pagination.'
        );
      rows.set(identifier, value);
    }
    const next = result.data.nextPage ?? result.data.next_page;
    if (next == null) return { rows: [...rows.values()], cursor: undefined };
    assertNewPageToken(cursors, next, () =>
      failure('repeated_cursor', 'Memberspot repeated a pagination cursor.')
    );
    cursor = next;
  }
  return { rows: [...rows.values()], cursor };
}

const userIdentity = z.object({
  uid: id,
  email: z.string()
});
const user = userIdentity.extend({
  created: date,
  firstname: z.string().nullish(),
  name: z.string().nullish()
});
const memberOutput = z.object({
  userId: id,
  email: z.string(),
  firstName: z.string().nullable(),
  lastName: z.string().nullable(),
  createdAt: date
});
const memberEvent = memberOutput.extend({
  kind: z.literal('member.created'),
  eventId: z.string()
});
export const memberEvents = triggerGroup(spec, {
  key: 'member_events',
  name: 'Member Events',
  description: 'Watch recently created member profiles in the connected school.',
  eventSchema: memberEvent
})
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      const now = Date.now();
      const client = new Client(ctx.auth);
      const { account } = source(ctx.auth.token);
      const sweep = resume(ctx.input.state, account, now);
      if (sweep.baseline) return { events: [], updatedState: sweep.baseline };
      const { rows, cursor, lost } = await scan(
        account,
        user,
        lastLoadedId => client.listUsers({ lastLoadedId, pageLength }),
        row => row.uid,
        sweep.cursor
      );
      return {
        updatedState: sweep.next(cursor, lost),
        events: rows
          .filter(row => recent(row.created, sweep.from, now))
          .map(row => {
            const eventId = identity([
              'member.created',
              row.uid,
              new Date(row.created).toISOString()
            ]);
            return {
              idempotencyKey: eventId,
              payload: {
                kind: 'member.created',
                eventId,
                userId: row.uid,
                email: row.email,
                firstName: row.firstname ?? null,
                lastName: row.name ?? null,
                createdAt: row.created
              }
            };
          })
      };
    }
  })
  .routingMatchers(route)
  .build();

export const memberCreated = SlateTrigger.create(spec, {
  key: 'member_created',
  name: 'Member Created',
  description: 'Receive a member profile when a recent creation is observed in Memberspot.'
})
  .triggerGroup(memberEvents)
  .input(memberEvent)
  .output(memberOutput)
  .eventAttributes(['userId'])
  .matches(value => memberEvent.safeParse(value).success)
  .map(async ({ input: { kind, eventId, ...output } }) => ({
    type: kind,
    id: eventId,
    output
  }))
  .build();

const examSelection = z.object({
  examId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,256}$/)
    .describe('Exam ID to watch. Call list_exams to find exam IDs.')
});
const examRun = z.object({
  id,
  courseId: id,
  chapterId: id,
  postId: id,
  ended: date.nullish(),
  hasPassed: z.boolean().nullish(),
  pointsScored: z.number().nullish(),
  possibleScore: z.number()
});
const examResult = userIdentity.extend({
  id,
  runs: z.array(examRun).nullish(),
  lastRun: z.union([examRun, z.strictObject({}).transform(() => null)]).nullish(),
  lastSuccessfullRun: z.union([examRun, z.strictObject({}).transform(() => null)]).nullish()
});
const examOutput = z.object({
  examId: id,
  courseId: id,
  chapterId: id,
  postId: id,
  userId: id,
  runId: id,
  email: z.string(),
  endedAt: date,
  passed: z.boolean().nullable(),
  pointsScored: z.number().nullable(),
  possibleScore: z.number()
});
const examEvent = examOutput.extend({
  kind: z.literal('exam.completed'),
  eventId: z.string()
});
export const examEvents = triggerGroup(spec, {
  key: 'exam_events',
  name: 'Exam Events',
  description: 'Watch recently finished attempts for a selected exam.',
  selectionSchema: examSelection,
  eventSchema: examEvent
})
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      const selected = examSelection.safeParse(ctx.input.selection);
      if (!selected.success)
        throw failure('invalid_exam', 'Choose the Memberspot exam to watch.');
      const { examId } = selected.data;
      const now = Date.now();
      const client = new Client(ctx.auth);
      const { account } = source(ctx.auth.token);
      const sweep = resume(ctx.input.state, identity([account, examId]), now);
      if (sweep.baseline) return { events: [], updatedState: sweep.baseline };
      const { rows, cursor, lost } = await scan(
        account,
        examResult,
        lastLoadedId => client.getExamResults(examId, { lastLoadedId, pageLength }),
        row => row.id,
        sweep.cursor
      );
      const events = new Map<
        string,
        { payload: z.infer<typeof examEvent>; idempotencyKey: string }
      >();
      for (const row of rows) {
        const runs = [...(row.runs ?? []), row.lastRun, row.lastSuccessfullRun];
        for (const run of runs) {
          if (!run?.ended || !recent(run.ended, sweep.from, now)) continue;
          const eventId = identity(['exam.completed', examId, row.uid, run.id]);
          if (events.has(eventId)) continue;
          events.set(eventId, {
            idempotencyKey: eventId,
            payload: {
              kind: 'exam.completed',
              eventId,
              examId,
              runId: run.id,
              courseId: run.courseId,
              chapterId: run.chapterId,
              postId: run.postId,
              userId: row.uid,
              email: row.email,
              endedAt: run.ended,
              passed: run.hasPassed ?? null,
              pointsScored: run.pointsScored ?? null,
              possibleScore: run.possibleScore
            }
          });
        }
      }
      return { events: [...events.values()], updatedState: sweep.next(cursor, lost) };
    }
  })
  .routingMatchers(route)
  .build();

export const examCompleted = SlateTrigger.create(spec, {
  key: 'exam_completed',
  name: 'Exam Completed',
  description:
    'Receive a finished exam attempt, including its score and pass result when available.'
})
  .triggerGroup(examEvents)
  .input(examEvent)
  .output(examOutput)
  .eventAttributes(['examId', 'courseId', 'userId', 'passed'])
  .matches(value => examEvent.safeParse(value).success)
  .map(async ({ input: { kind, eventId, ...output } }) => ({
    type: kind,
    id: eventId,
    output
  }))
  .build();

const courseSelection = z.object({
  courseId: id.describe('Course ID to watch. Call list_courses to find course IDs.')
});
const count = z.number().int().nonnegative();
const progress = z.object({
  courseId: id,
  completedPosts: count.nullish(),
  activePosts: count.nullish(),
  updatedAt: date.nullish()
});
const courseUser = userIdentity.extend({ progress: z.array(progress).optional() });
const progressCounts = z.object({ completedPosts: count, activePosts: count });
const courseOutput = progressCounts.extend({
  courseId: id,
  userId: id,
  email: z.string(),
  previousCompletedPosts: count,
  previousActivePosts: count,
  observedAt: date,
  updatedAt: date.nullable()
});
const courseEvent = courseOutput.extend({
  kind: z.literal('course.progress.changed'),
  eventId: z.string()
});
const checkpoint = z.object({
  account: z.string(),
  courseId: id,
  revision: count,
  // [user ID, completed lessons, available lessons]
  rows: z.array(z.tuple([id, count, count])).max(maxTracked),
  cursor: z.string().min(1).optional()
});

export const courseEvents = triggerGroup(spec, {
  key: 'course_events',
  name: 'Course Events',
  description: 'Watch changes to lesson counts for members of a selected course.',
  selectionSchema: courseSelection,
  eventSchema: courseEvent
})
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      const selected = courseSelection.safeParse(ctx.input.selection);
      if (!selected.success)
        throw failure('invalid_course', 'Choose the Memberspot course to watch.');
      const { courseId } = selected.data;
      const saved = ctx.input.state == null ? null : checkpoint.safeParse(ctx.input.state);
      if (saved && !saved.success)
        throw failure(
          'invalid_checkpoint',
          'The saved Memberspot course checkpoint is invalid.'
        );
      const { account } = source(ctx.auth.token);
      const previous =
        saved?.data?.account === account && saved.data.courseId === courseId
          ? saved.data
          : undefined;
      const previousRows = new Map(previous?.rows.map(row => [row[0], row]));
      const revision = (previous?.revision ?? 0) + 1;
      const client = new Client(ctx.auth);
      const { rows, cursor } = await scan(
        account,
        courseUser,
        lastLoadedId => client.listUsers({ courseId, lastLoadedId, pageLength }),
        row => row.uid,
        previous?.cursor
      );
      const observedAt = new Date().toISOString();
      // A single-poll scan replaces the snapshot; a partial one updates the rows it read.
      const nextRows = new Map(previous?.cursor || cursor ? previousRows : []);
      let unwatched = 0;
      const keep = (row: z.infer<typeof checkpoint>['rows'][number]) => {
        if (nextRows.has(row[0]) || nextRows.size < maxTracked) nextRows.set(row[0], row);
        else unwatched++;
      };
      const events: { payload: z.infer<typeof courseEvent>; idempotencyKey: string }[] = [];
      for (const row of rows) {
        const old = previousRows.get(row.uid);
        const course = row.progress?.find(value => value.courseId === courseId);
        if (course?.activePosts == null || course.completedPosts == null) {
          // An omitted progress field or count is not evidence that the lesson count changed.
          if (old) keep(old);
          continue;
        }
        const { activePosts, completedPosts, updatedAt } = course;
        keep([row.uid, completedPosts, activePosts]);
        if (!old || (old[1] === completedPosts && old[2] === activePosts)) continue;
        const eventId = identity([
          'course.progress.changed',
          account,
          courseId,
          row.uid,
          String(revision),
          String(completedPosts),
          String(activePosts)
        ]);
        events.push({
          idempotencyKey: eventId,
          payload: {
            kind: 'course.progress.changed',
            eventId,
            userId: row.uid,
            email: row.email,
            courseId,
            completedPosts,
            activePosts,
            previousCompletedPosts: old[1],
            previousActivePosts: old[2],
            observedAt,
            updatedAt: updatedAt ?? null
          }
        });
      }
      if (unwatched) {
        ctx.warn({
          message: 'Memberspot course is very large; progress is watched for 20,000 members.',
          unwatched
        });
      }
      return {
        events,
        updatedState: { account, courseId, revision, rows: [...nextRows.values()], cursor }
      };
    }
  })
  .routingMatchers(route)
  .build();

export const courseProgressChanged = SlateTrigger.create(spec, {
  key: 'course_progress_changed',
  name: 'Course Progress Changed',
  description:
    'Receive previous and current completed and available lesson counts when they change.'
})
  .triggerGroup(courseEvents)
  .input(courseEvent)
  .output(courseOutput)
  .eventAttributes(['courseId', 'userId'])
  .matches(value => courseEvent.safeParse(value).success)
  .map(async ({ input: { kind, eventId, ...output } }) => ({
    type: kind,
    id: eventId,
    output
  }))
  .build();
