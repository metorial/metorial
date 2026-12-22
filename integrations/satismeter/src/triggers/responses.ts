import { assertNewPageToken, parseWithServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { SatisMeterClient } from '../lib/client';
import { exactId, incomplete } from '../lib/contracts';
import { spec } from '../spec';

const DAY = 86_400_000;
const time = z.number().int().min(0).max(8_640_000_000_000_000);
const projectId = z
  .string()
  .regex(/^[A-Za-z0-9_-]+$/)
  .max(128);
const selectionSchema = z.object({
  projectId: projectId.describe('Project ID from SatisMeter Settings → Integrations → API.')
});
const checkpoint = z.object({
  projectId,
  from: time,
  pending: z
    .object({ until: time, cursors: z.array(z.string().min(1)).min(1).max(1000) })
    .optional()
});
const output = z.object({
  responseId: z.string().min(1),
  projectId,
  surveyId: z.string().min(1),
  createdAt: z.iso.datetime({ offset: true }),
  answers: z.array(z.record(z.string(), z.unknown())),
  completed: z.boolean().optional(),
  rating: z.number().optional(),
  feedback: z.string().optional()
});

export const responseEvents = triggerGroup(spec, {
  key: 'responses',
  name: 'Survey Responses',
  selectionSchema,
  eventSchema: output
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { projectId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select the SatisMeter project ID from its API settings.'
      );
      exactId(projectId);
      const client = new SatisMeterClient(ctx.auth.token, ctx.auth.writeKey);
      if (ctx.input.state === null) {
        const from = Date.now();
        await client.getProject(projectId);
        return { events: [], updatedState: { projectId, from } };
      }
      const {
        projectId: savedProject,
        from,
        pending
      } = parseWithServiceError(
        checkpoint,
        ctx.input.state,
        'The survey response checkpoint is invalid.'
      );
      if (savedProject !== projectId || (pending && pending.until <= from)) incomplete();
      const until = pending?.until ?? Math.min(Date.now() - 120_000, from + DAY);
      if (until <= from) return { events: [] };
      const cursors = new Set(pending?.cursors);
      let cursor = pending?.cursors.at(-1);
      const events = new Map<
        string,
        { payload: z.infer<typeof output>; idempotencyKey: string }
      >();
      for (let page = 0; page < 4; page++) {
        const result = await client.listResponses({
          projectId,
          // The API documents strict date bounds; use one extra millisecond
          // on the lower side and enforce a disjoint [from, until) locally.
          startDate: new Date(Math.max(0, from - 1)).toISOString(),
          endDate: new Date(until).toISOString(),
          pageCursor: cursor,
          pageSize: 100
        });
        for (const row of result.data) {
          if (row.project !== projectId) incomplete();
          const created = Date.parse(row.created);
          if (!Number.isFinite(created)) incomplete();
          if (created < from || created >= until) continue;
          const payload = parseWithServiceError(
            output,
            {
              responseId: row.id,
              projectId: row.project,
              surveyId: row.campaign,
              createdAt: row.created,
              answers: row.answers,
              completed: row.completed,
              rating: row.rating,
              feedback: row.feedback
            },
            'SatisMeter returned an invalid response record.'
          );
          const id = JSON.stringify([projectId, payload.responseId]);
          events.set(id, { payload, idempotencyKey: id });
        }
        cursor = result.nextPageCursor;
        if (!cursor)
          return { events: [...events.values()], updatedState: { projectId, from: until } };
        assertNewPageToken(cursors, cursor, incomplete);
        if (cursors.size > 1000) incomplete();
      }
      return {
        events: [...events.values()],
        updatedState: { projectId, from, pending: { until, cursors: [...cursors] } }
      };
    }
  })
  .routingMatchers(async () => []) // An authenticated poll is scoped to its selected project.
  .build();

export const responseRecorded = SlateTrigger.create(spec, {
  key: 'response_recorded',
  name: 'Survey Response Recorded'
})
  .triggerGroup(responseEvents)
  .input(output)
  .output(output)
  .eventAttributes(['projectId', 'surveyId', 'responseId', 'completed'])
  .matches(payload => output.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'response.recorded',
    id: JSON.stringify([input.projectId, input.responseId]),
    output: input
  }))
  .build();
