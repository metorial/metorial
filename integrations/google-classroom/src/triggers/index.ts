import {
  createGoogleIdentityClient,
  googleIdentityActionScopes
} from '@slates/google-identity-recipes';
import {
  allOf,
  assertNewPageToken,
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { ClassroomClient } from '../lib/client';
import { googleClassroomActionScopes } from '../scopes';
import { spec } from '../spec';

const id = z
  .string()
  .regex(/^[A-Za-z0-9_-]+$/)
  .max(256);
const token = z.string().min(1).max(4096);
const timestamp = z.iso.datetime(); // Google generates UTC timestamps with up to 9 fractional digits.
const timestampKey = (value: string) => {
  const [whole, fraction = ''] = value.slice(0, -1).split('.');
  return `${whole}.${fraction.padEnd(9, '0')}Z`;
};
const selectionSchema = z.object({
  courseId: id.describe('Classroom-assigned ID of the course. Use List Courses to find it.')
});
const courseWorkSchema = z.object({
  courseId: id,
  id,
  title: z.string().min(1).max(3000),
  state: z.literal('PUBLISHED'),
  updateTime: timestamp,
  creationTime: timestamp,
  alternateLink: z.url().optional(),
  workType: z.string().optional()
});
const pageSchema = z.object({
  courseWork: z.array(courseWorkSchema).max(100).default([]),
  nextPageToken: z.union([token, z.literal('')]).optional()
});
const coursePageSchema = z.object({
  courses: z.array(z.object({ id, name: z.string() })).default([]),
  nextPageToken: z.union([token, z.literal('')]).optional()
});
const checkpointSchema = selectionSchema.extend({
  accountId: id,
  after: timestamp,
  scan: z
    .object({
      through: timestamp,
      cursor: token.optional(),
      lastUpdate: timestamp.optional(),
      recentTokens: z.array(z.string()).max(16).optional()
    })
    .optional()
});
const eventSchema = courseWorkSchema.omit({ id: true }).extend({
  type: z.literal('coursework.changed'),
  courseWorkId: id,
  eventId: z.string()
});
type Event = z.infer<typeof eventSchema>;
const accountId = async (ctx: { auth: { token: string } }) =>
  parseWithServiceError(
    id,
    (await createGoogleIdentityClient(ctx).getCurrentUser()).id,
    'Google returned an invalid account ID.'
  );
const pageBudget = 4;

export const courseWorkEvents = triggerGroup(spec, {
  key: 'coursework_events',
  name: 'Classroom Coursework',
  description: 'Watch published coursework in one Google Classroom course.',
  selectionSchema,
  eventSchema
})
  .selectionOptions({
    courseId: {
      list: async ctx => {
        const pageToken =
          ctx.input.pageToken == null
            ? undefined
            : parseWithServiceError(
                token,
                ctx.input.pageToken,
                'Invalid Classroom course page token.'
              );
        const page = parseWithServiceError(
          coursePageSchema,
          await new ClassroomClient({ token: ctx.auth.token }).listCourses({
            pageToken,
            pageSize: 50
          }),
          'Google Classroom returned an invalid course list.'
        );
        const query = ctx.input.query?.trim().toLowerCase();
        return {
          options: page.courses
            .filter(
              course =>
                !query || course.name.toLowerCase().includes(query) || course.id === query
            )
            .map(course => ({ value: course.id, label: course.name })),
          nextPageToken: page.nextPageToken || null
        };
      }
    }
  })
  .routingMatchers(async ctx => [{ accountId: await accountId(ctx) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { courseId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a Google Classroom course.'
      );
      const owner = await accountId(ctx);
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              checkpointSchema,
              ctx.input.state,
              'Invalid Google Classroom coursework checkpoint.'
            );
      if (saved && (saved.accountId !== owner || saved.courseId !== courseId))
        throw createApiServiceError(
          'The coursework checkpoint belongs to a different Google account or course.'
        );
      const client = new ClassroomClient({ token: ctx.auth.token });
      const now = timestampKey(new Date().toISOString());
      const readPage = async (pageToken?: string) =>
        parseWithServiceError(
          pageSchema,
          await client.listCourseWork(courseId, {
            // PUBLISHED is the documented default, including for student connections.
            orderBy: 'updateTime desc',
            pageSize: 100,
            pageToken
          }),
          'Google Classroom returned an invalid published coursework page.'
        );
      const verifyCourse = (rows: z.infer<typeof courseWorkSchema>[]) => {
        if (rows.some(row => row.courseId !== courseId))
          throw createApiServiceError(
            'Google Classroom returned coursework from a different course.'
          );
      };
      if (!saved) {
        verifyCourse((await readPage()).courseWork);
        return { events: [], updatedState: { accountId: owner, courseId, after: now } };
      }

      const after = timestampKey(saved.after);
      const through = saved.scan
        ? timestampKey(saved.scan.through)
        : timestampKey(new Date(Date.now() - 120_000).toISOString());
      if (through <= after) return { events: [] };
      let cursor = saved.scan?.cursor;
      let lastUpdate = saved.scan?.lastUpdate;
      const visited = new Set(saved.scan?.recentTokens);
      const events = new Map<string, { payload: Event; idempotencyKey: string }>();

      // https://developers.google.com/workspace/classroom/reference/rest/v1/courses.courseWork/list
      for (let reads = 0; reads < pageBudget; reads++) {
        let page: z.infer<typeof pageSchema>;
        try {
          page = await readPage(cursor);
        } catch (error) {
          // A saved opaque cursor can become invalid; restart the same window, never advance it.
          if (reads !== 0 || !cursor || getUpstreamErrorStatus(error) !== 400) throw error;
          ctx.warn(
            'Google Classroom rejected a saved coursework page token. Restarting the same window.'
          );
          return {
            events: [],
            updatedState: { accountId: owner, courseId, after, scan: { through } }
          };
        }
        verifyCourse(page.courseWork);
        for (const work of page.courseWork) {
          const updated = timestampKey(work.updateTime);
          if (lastUpdate && updated > lastUpdate)
            throw createApiServiceError(
              'Google Classroom reordered coursework while paging. Retry the check.'
            );
          lastUpdate = updated;
          if (updated <= after || updated > through) continue;
          const { id: courseWorkId, ...output } = work;
          const eventId = seenEntryKey(
            JSON.stringify(['google-classroom', owner, courseId, courseWorkId, updated])
          );
          events.set(eventId, {
            payload: { type: 'coursework.changed', ...output, courseWorkId, eventId },
            idempotencyKey: eventId
          });
        }
        cursor = page.nextPageToken || undefined;
        if (!cursor || (lastUpdate && lastUpdate <= after)) {
          return {
            events: [...events.values()],
            updatedState: { accountId: owner, courseId, after: through }
          };
        }
        assertNewPageToken(visited, seenEntryKey(cursor), () =>
          createApiServiceError('Google Classroom repeated a coursework page token.')
        );
      }

      return {
        events: [...events.values()],
        updatedState: {
          accountId: owner,
          courseId,
          after,
          scan: { through, cursor, lastUpdate, recentTokens: [...visited].slice(-16) }
        }
      };
    }
  })
  .build();

export const courseWorkChanged = SlateTrigger.create(spec, {
  key: 'coursework_changed',
  name: 'Published Coursework Changed',
  description:
    'Published coursework shows a new update time. Multiple edits between checks may produce one event.'
})
  .triggerGroup(courseWorkEvents)
  .scopes(allOf(googleIdentityActionScopes, googleClassroomActionScopes.listCoursework))
  .input(eventSchema)
  .output(eventSchema.omit({ eventId: true, type: true }))
  .eventAttributes(['courseId', 'courseWorkId', 'workType'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { eventId, type, ...output } }) => ({ id: eventId, type, output }))
  .build();
