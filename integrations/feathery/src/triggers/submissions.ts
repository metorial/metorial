import { createHash } from 'node:crypto';
import {
  assertNewPageToken,
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { FeatheryClient } from '../lib/client';
import { spec } from '../spec';

const selectionSchema = z.object({
  formId: z.string().min(1).max(256).describe('Feathery form ID from list_forms.')
});
const rowSchema = z.looseObject({
  user_id: z.string().min(1),
  last_submitted: z.iso.datetime({ offset: true }),
  values: z.array(z.looseObject({ id: z.string() }))
});
const pageSchema = z.object({ results: z.array(rowSchema), next: z.url().nullable() });
const output = z.object({
  formId: selectionSchema.shape.formId,
  userId: rowSchema.shape.user_id,
  lastSubmittedAt: rowSchema.shape.last_submitted,
  submission: rowSchema
});
const payload = output.extend({
  id: z.string(),
  type: z.literal('submission.completed_observed')
});
const pageBudget = 3;
const pageSize = 50;
const windowMs = 60 * 60_000;

export const submissions = triggerGroup(spec, {
  key: 'form_submissions',
  name: 'Form Submissions',
  selectionSchema,
  eventSchema: payload
})
  .routingMatchers(async ({ auth }) => [
    {
      region: auth.region ?? 'us',
      credentialScope: createHash('sha256').update(auth.token).digest('base64url')
    }
  ])
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      const { formId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a Feathery form.'
      );
      const api = new FeatheryClient(ctx.auth);
      const now = Date.now();
      const startTime = new Date(now - windowMs).toISOString();
      const endTime = new Date(now).toISOString();
      const events = new Map<
        string,
        { payload: z.infer<typeof payload>; idempotencyKey: string }
      >();
      const cursors = new Set<string>();
      let pageUrl: string | undefined;
      for (let page = 0; page < pageBudget; page++) {
        const batch = parseWithServiceError(
          pageSchema,
          await api.listSubmissions({
            formId,
            startTime,
            endTime,
            completed: true,
            pageSize,
            pageUrl
          }),
          'Feathery returned an invalid completed submission page.'
        );
        for (const row of batch.results) {
          const submitted = Date.parse(row.last_submitted);
          if (submitted < now - windowMs || submitted > now) continue;
          const id = JSON.stringify([formId, row.user_id, row.last_submitted]);
          events.set(id, {
            payload: {
              type: 'submission.completed_observed',
              id,
              formId,
              userId: row.user_id,
              lastSubmittedAt: row.last_submitted,
              submission: row
            },
            idempotencyKey: id
          });
        }
        if (batch.next === null) return { events: [...events.values()] };
        assertNewPageToken(cursors, batch.next, () =>
          createApiServiceError('Feathery repeated a submission page.')
        );
        const next = new URL(batch.next);
        const [nextStart] = next.searchParams.getAll('start_time');
        const [nextEnd] = next.searchParams.getAll('end_time');
        const sameValue = (name: string, value: string) => {
          const values = next.searchParams.getAll(name);
          return values.length === 1 && values[0] === value;
        };
        if (
          !nextStart ||
          !nextEnd ||
          !sameValue('start_time', nextStart) ||
          !sameValue('end_time', nextEnd) ||
          Date.parse(nextStart) !== now - windowMs ||
          Date.parse(nextEnd) !== now ||
          !sameValue('form_id', formId) ||
          !sameValue('completed', 'true') ||
          !sameValue('page_size', String(pageSize))
        ) {
          throw createApiServiceError(
            'Feathery changed the completed submission filters while paging.'
          );
        }
        pageUrl = batch.next;
      }
      ctx.warn('feathery_poll_page_budget_reached');
      // These are mutable submission pages, not an ordered event log.
      return { events: [...events.values()] };
    }
  })
  .build();

export const completedSubmissionObserved = SlateTrigger.create(spec, {
  key: 'completed_submission_observed',
  name: 'Completed Form Submission Observed'
})
  .triggerGroup(submissions)
  .input(payload)
  .output(output)
  .eventAttributes(['formId', 'userId'])
  .matches(value => payload.safeParse(value).success)
  .map(async ({ input: { type, id, ...output } }) => ({ type, id, output }))
  .build();
