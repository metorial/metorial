import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { spec } from '../spec';
import { isInvalidCursor, TriggerClient } from './client';

const type = 'submission.created';
const id = z.string().regex(/^[A-Za-z0-9_-]+$/);
const cursor = z.string().min(1).max(8192);
const time = z.iso.datetime({ offset: true });
const selectionSchema = z.object({
  formId: id.describe('The Formcarry form to watch for new submissions.')
});
const page = z.object({ next_cursor: cursor.nullable() });
const formsPage = page.extend({
  data: z.array(z.object({ id, name: z.string() }))
});
const submissionSchema = z
  .object({
    id,
    form_id: id,
    created_at: time,
    spam: z.boolean(),
    fields: z.array(z.object({ key: z.string(), value: z.unknown() }).passthrough())
  })
  .passthrough();
const submissionsPage = page.extend({ data: z.array(submissionSchema) });
const stateSchema = selectionSchema.extend({
  since: time,
  pending: z.object({ until: time, cursor, emittedIds: z.array(id).default([]) }).optional()
});
const outputSchema = z.object({
  formId: id,
  submissionId: id,
  submittedAt: time,
  isSpam: z.boolean(),
  submission: submissionSchema
});
const eventSchema = outputSchema.extend({ type: z.literal(type) });
const eventId = (value: z.infer<typeof outputSchema>) =>
  JSON.stringify([value.formId, value.submissionId]);
const pageLimit = 5;
const settleDelayMs = 120_000;

export const submissions = triggerGroup(spec, {
  key: 'submissions',
  name: 'Form Submissions',
  eventSchema,
  selectionSchema
})
  .selectionOptions({
    formId: {
      async list(ctx) {
        const pageToken = parseWithServiceError(
          cursor.nullable(),
          ctx.input.pageToken,
          'Invalid Formcarry form-list cursor.'
        );
        const client = TriggerClient.forTriggers(ctx.auth);
        const result = parseWithServiceError(
          formsPage,
          await client.listForms(pageToken ?? undefined),
          'Formcarry returned an invalid form list.'
        );
        const query = ctx.input.query?.toLowerCase();
        return {
          options: result.data
            .filter(form => !query || `${form.name} ${form.id}`.toLowerCase().includes(query))
            .map(form => ({ value: form.id, label: form.name || form.id })),
          nextPageToken: result.next_cursor
        };
      }
    }
  })
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      const { formId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a Formcarry form.'
      );
      const client = TriggerClient.forTriggers(ctx.auth);
      if (ctx.input.state == null) {
        const since = new Date(Date.now()).toISOString();
        const check = parseWithServiceError(
          submissionsPage,
          await client.listSubmissions(formId, { limit: 1 }),
          'Formcarry returned an invalid submission list.'
        );
        if (check.data.some(row => row.form_id !== formId))
          throw createApiServiceError('Formcarry returned a submission for another form.');
        return { events: [], updatedState: { formId, since } };
      }

      const state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'Invalid Formcarry submission checkpoint.'
      );
      if (state.formId !== formId)
        throw createApiServiceError(
          'The Formcarry submission checkpoint belongs to another form.'
        );
      const until = state.pending?.until ?? new Date(Date.now() - settleDelayMs).toISOString();
      const start = Date.parse(state.since);
      const end = Date.parse(until);
      if (end <= start) {
        if (state.pending)
          throw createApiServiceError(
            'The Formcarry submission checkpoint has an invalid window.'
          );
        return { events: [] };
      }
      let token = state.pending?.cursor;
      let restarted = false;
      const cursors = new Set(token ? [token] : []);
      // Checkpoint and emitted events commit together. Retain all delivered
      // IDs until this window ends, even if a cursor expires after 24 hours.
      const emittedIds = new Set(state.pending?.emittedIds);
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      for (let i = 0; i < pageLimit; i++) {
        let response: unknown;
        try {
          response = await client.listSubmissions(formId, {
            created_after: state.since,
            created_before: until,
            cursor: token,
            limit: 100
          });
        } catch (error) {
          if (!token || restarted || !isInvalidCursor(error)) throw error;
          ctx.warn('formcarry_submission_cursor_invalid');
          restarted = true;
          token = undefined;
          cursors.clear();
          i--;
          continue;
        }
        const result = parseWithServiceError(
          submissionsPage,
          response,
          'Formcarry returned an invalid submission page.'
        );
        for (const submission of result.data) {
          if (submission.form_id !== formId)
            throw createApiServiceError('Formcarry returned a submission for another form.');
          const submittedAt = Date.parse(submission.created_at);
          if (submittedAt < start || submittedAt >= end)
            throw createApiServiceError(
              'Formcarry returned a submission outside the scan window.'
            );
          if (emittedIds.has(submission.id)) continue;
          emittedIds.add(submission.id);
          const payload = {
            type,
            formId,
            submissionId: submission.id,
            submittedAt: submission.created_at,
            isSpam: submission.spam,
            submission
          } as const;
          events.push({ payload, idempotencyKey: eventId(payload) });
        }
        if (!result.next_cursor) {
          return {
            events,
            updatedState: { formId, since: until }
          };
        }
        if (cursors.has(result.next_cursor))
          throw createApiServiceError('Formcarry returned a repeated submission cursor.');
        cursors.add(result.next_cursor);
        token = result.next_cursor;
      }
      return {
        events,
        updatedState: {
          formId,
          since: state.since,
          pending: { until, cursor: token, emittedIds: [...emittedIds] }
        }
      };
    }
  })
  .routingMatchers(async () => []) // Polls use the current connection and selected form.
  .build();

export const submissionCreated = SlateTrigger.create(spec, {
  key: 'submission_created',
  name: 'Submission Created',
  description: 'A new submission was saved to the selected form.'
})
  .triggerGroup(submissions)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['formId', 'submissionId', 'isSpam'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ({ input: { type, ...output } }) => ({ type, id: eventId(output), output }))
  .build();
