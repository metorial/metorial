import { createHash } from 'node:crypto';
import {
  assertNewPageToken,
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const selectionSchema = z.object({
  formId: z
    .string()
    .regex(/^[1-9]\d*$/)
    .describe('Numeric form ID from list_forms.')
});
const rowSchema = z.object({
  id: z.int().positive(),
  form_id: z.int().positive(),
  response: z.record(z.string(), z.unknown()),
  created_at: z.iso.datetime({ offset: true }),
  deleted_at: z.iso.datetime({ offset: true }).nullish()
});
const pageSchema = z.object({
  data: z.array(rowSchema),
  cursor: z.object({ after: z.string().min(1).nullable() })
});
const output = z.object({
  formId: z.string(),
  responseId: z.number(),
  createdAt: rowSchema.shape.created_at,
  response: rowSchema.shape.response
});
const payload = output.extend({ type: z.literal('response.created'), id: z.string() });
const windowMs = 60 * 60_000;
const pageSize = 50;
const pageBudget = 3;

export const responses = triggerGroup(spec, {
  key: 'form_responses',
  name: 'Form Responses',
  selectionSchema,
  eventSchema: payload
})
  .routingMatchers(async ({ auth }) => [
    { credentialScope: createHash('sha256').update(auth.token).digest('base64url') }
  ])
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      const { formId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a ByteForms form.'
      );
      const api = new Client(ctx.auth);
      const now = Date.now();
      const events = new Map<
        string,
        { payload: z.infer<typeof payload>; idempotencyKey: string }
      >();
      const cursors = new Set<string>();
      let after: string | undefined;
      for (let page = 0; page < pageBudget; page++) {
        const batch = parseWithServiceError(
          pageSchema,
          await api.listFormResponses(formId, { limit: pageSize, order: 'desc', after }),
          'ByteForms returned an invalid response page.'
        );
        for (const row of batch.data) {
          if (String(row.form_id) !== formId) {
            throw createApiServiceError('ByteForms returned a response for a different form.');
          }
          const created = Date.parse(row.created_at);
          if (row.deleted_at || created < now - windowMs || created > now) continue;
          const id = `${formId}:${row.id}`;
          events.set(id, {
            payload: {
              type: 'response.created',
              id,
              formId,
              responseId: row.id,
              createdAt: row.created_at,
              response: row.response
            },
            idempotencyKey: id
          });
        }
        if (batch.cursor.after == null) return { events: [...events.values()] };
        assertNewPageToken(cursors, batch.cursor.after, () =>
          createApiServiceError('ByteForms repeated the response cursor.')
        );
        after = batch.cursor.after;
      }
      ctx.warn('byteforms_poll_page_budget_reached');
      // ByteForms does not document a resumable snapshot across polls.
      // Re-scan the recent window; do not persist a watermark past unread rows.
      return { events: [...events.values()] };
    }
  })
  .build();

export const responseCreated = SlateTrigger.create(spec, {
  key: 'response_created',
  name: 'Form Response Created'
})
  .triggerGroup(responses)
  .input(payload)
  .output(output)
  .eventAttributes(['formId', 'responseId'])
  .matches(value => payload.safeParse(value).success)
  .map(async ({ input: { type, id, ...output } }) => ({ type, id, output }))
  .build();
