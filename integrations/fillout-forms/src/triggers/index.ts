import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { submissionSchema } from '../lib/types';
import { baseUrl } from '../lib/validation';
import { spec } from '../spec';

const selectionSchema = z.object({
  formId: z
    .string()
    .min(1)
    .describe('Select a form accessible to the connected Fillout account.')
});
const boundarySchema = z
  .object({
    offset: z.number().int().positive(),
    anchor: z.string().min(1),
    total: z.number().int().positive()
  })
  .refine(value => value.offset < value.total);
const stateSchema = z
  .object({
    formId: z.string(),
    origin: z.url(),
    since: z.iso.datetime(),
    pending: z
      .object({ end: z.iso.datetime(), boundary: boundarySchema.optional() })
      .optional()
  })
  .refine(value => !value.pending || value.pending.end > value.since);
const type = 'submission.finished';
const occurredAt = z.iso.datetime({ offset: true });
const eventSchema = z.object({
  type: z.literal(type),
  formId: z.string().min(1),
  submissionId: z.string().min(1),
  submittedAt: occurredAt,
  submission: submissionSchema
});
const outputSchema = eventSchema.omit({ type: true });
const eventKey = (event: z.infer<typeof eventSchema>) =>
  JSON.stringify([type, event.formId, event.submissionId]);
const delay = 120_000;
const pageSize = 100;

export const formSubmissions = triggerGroup(spec, {
  key: 'form_submissions',
  name: 'Form Submissions',
  eventSchema,
  selectionSchema
})
  .selectionOptions({
    formId: {
      async list(ctx) {
        if (ctx.input.pageToken !== null)
          throw createApiServiceError('Fillout form discovery does not use a page token.');
        const client = new Client({
          ...ctx.auth,
          baseUrl: ctx.auth.baseUrl ?? ctx.config.baseUrl
        });
        const query = ctx.input.query?.toLowerCase();
        return {
          options: (await client.listForms())
            .filter(
              form => !query || `${form.name} ${form.formId}`.toLowerCase().includes(query)
            )
            .map(form => ({ value: form.formId, label: form.name || form.formId })),
          nextPageToken: null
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
        'Select a Fillout form.'
      );
      const origin = baseUrl(ctx.auth.baseUrl ?? ctx.config.baseUrl);
      const client = new Client({ token: ctx.auth.token, baseUrl: origin });
      if (ctx.input.state == null) {
        await client.getForm(formId);
        return {
          events: [],
          updatedState: { formId, origin, since: new Date(Date.now()).toISOString() }
        };
      }
      const state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'Invalid Fillout polling state.'
      );
      if (state.formId !== formId || state.origin !== origin)
        throw createApiServiceError(
          'The Fillout polling state belongs to another form or region.'
        );
      const start = Date.parse(state.since);
      const end = state.pending?.end ?? new Date(Date.now() - delay).toISOString();
      const until = Date.parse(end);
      if (until <= start) return { events: [] };
      let boundary = state.pending?.boundary;
      const events = new Map<
        string,
        { payload: z.infer<typeof eventSchema>; idempotencyKey: string }
      >();
      for (let page = 0; page < 5; page++) {
        const offset = boundary?.offset ?? 0;
        const result = await client.listSubmissions(formId, {
          status: 'finished',
          includePreview: false,
          sort: 'asc',
          // Both provider date bounds are exclusive; filter [since, end) ourselves.
          afterDate: new Date(Math.max(0, start - 1000)).toISOString(),
          beforeDate: end,
          limit: pageSize,
          offset
        });
        if (
          result.responses.length > pageSize ||
          result.responses.length !==
            Math.max(0, Math.min(pageSize, result.totalResponses - offset))
        )
          throw createApiServiceError('Fillout returned an incomplete submission page.');
        // The last row of one page must still be the first row of the next. If
        // rows shifted, replay the fixed window with the same event IDs.
        if (
          boundary &&
          (result.totalResponses !== boundary.total ||
            result.responses[0]?.submissionId !== boundary.anchor)
        ) {
          ctx.warn('fillout_polling_page_drift');
          boundary = undefined;
          continue;
        }
        for (const submission of boundary ? result.responses.slice(1) : result.responses) {
          const submittedAt = parseWithServiceError(
            occurredAt,
            submission.submissionTime,
            'Fillout returned an invalid submission time.'
          );
          const time = Date.parse(submittedAt);
          if (time < start || time >= until) continue;
          const payload = parseWithServiceError(
            eventSchema,
            {
              type,
              formId,
              submissionId: submission.submissionId,
              submittedAt,
              submission
            },
            'Fillout returned an invalid submission.'
          );
          const idempotencyKey = eventKey(payload);
          events.set(idempotencyKey, { payload, idempotencyKey });
        }
        const nextOffset = offset + result.responses.length;
        if (nextOffset >= result.totalResponses)
          return {
            events: [...events.values()],
            updatedState: { formId, origin, since: end }
          };
        boundary = {
          offset: nextOffset - 1,
          anchor: result.responses[result.responses.length - 1]!.submissionId,
          total: result.totalResponses
        };
      }
      return {
        events: [...events.values()],
        updatedState: { ...state, pending: { end, boundary } }
      };
    }
  })
  .routingMatchers(async ctx => {
    const origin = baseUrl(ctx.auth.baseUrl ?? ctx.config.baseUrl);
    return [
      {
        origin,
        credentialFingerprint: createHash('sha256')
          .update('fillout:form-submissions:')
          .update(ctx.auth.token)
          .digest('hex')
      }
    ];
  })
  .build();

export const submissionFinished = SlateTrigger.create(spec, {
  key: 'submission_finished',
  name: 'Submission Finished'
})
  .triggerGroup(formSubmissions)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['formId', 'submissionId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { type, ...output } }) => ({
    type,
    id: eventKey({ type, ...output }),
    output
  }))
  .build();
