import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { BoloFormsClient } from '../lib/client';
import { spec } from '../spec';

const formId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const selection = z.object({
  formId: formId.describe('ID of the BoloSign form whose submissions you want to receive.')
});
const response = z.object({
  formId,
  responseId: z.string().regex(/^(?:[\da-f]{24}|[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})$/i),
  submittedAt: z.iso.datetime({ offset: true }),
  answers: z.record(z.string(), z.unknown())
});
const responsePage = z.object({
  responses: z.array(response),
  pagination: z.object({
    currentPage: z.number().int().positive(),
    totalPages: z.number().int().nonnegative().optional(),
    hasNextPage: z.boolean()
  })
});
const eventId = (row: z.infer<typeof response>) => `${row.formId}:${row.responseId}`;
const lookback = 60 * 60 * 1000;
const pageLimit = 5;

export const formResponses = triggerGroup(spec, {
  key: 'form_responses',
  name: 'Form Responses',
  eventSchema: response,
  selectionSchema: selection
})
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      let { formId } = parseWithServiceError(
        selection,
        ctx.input.selection,
        'Select a BoloSign form ID.'
      );
      let client = new BoloFormsClient({ token: ctx.auth.token });
      let now = Date.now();
      let events = new Map<string, z.infer<typeof response>>();
      // The API has neither a timestamp filter nor a documented stable sort.
      // Re-read a bounded set of pages from the start; never claim a checkpoint.
      let page = 1;
      for (let read = 1; read <= pageLimit; read++, page++) {
        let result = parseWithServiceError(
          responsePage,
          await client.getFormResponses({ formId, page, limit: 100 }),
          'BoloSign returned an invalid form response page.'
        );
        if (
          result.pagination.currentPage !== page ||
          result.responses.some(row => row.formId !== formId)
        ) {
          throw createApiServiceError(
            'BoloSign returned responses for a different form or page.'
          );
        }
        for (let row of result.responses) {
          let time = Date.parse(row.submittedAt);
          if (time >= now - lookback && time <= now) events.set(eventId(row), row);
        }
        if (!result.pagination.hasNextPage) break;
        if (read === pageLimit) ctx.warn('boloforms_form_responses_poll_page_limit');
        // The order is undocumented. When oldest come first, continue at the newest pages.
        let [first, last] = [result.responses[0], result.responses.at(-1)];
        if (
          page === 1 &&
          first &&
          last &&
          Date.parse(first.submittedAt) < Date.parse(last.submittedAt)
        ) {
          page = Math.max(page, (result.pagination.totalPages ?? 0) - pageLimit + 1);
        }
      }
      return {
        events: [...events].map(([idempotencyKey, payload]) => ({ idempotencyKey, payload }))
      };
    }
  })
  .routingMatchers(async ({ auth }) => [
    {
      connection: createHash('sha256').update(auth.token).digest('hex')
    }
  ])
  .build();

export const formResponseSubmitted = SlateTrigger.create(spec, {
  key: 'form_response_submitted',
  name: 'Form Response Submitted'
})
  .triggerGroup(formResponses)
  .input(response)
  .output(response)
  .eventAttributes(['formId', 'responseId'])
  .matches(payload => response.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'form_response.submitted',
    id: eventId(input),
    output: input
  }))
  .build();
