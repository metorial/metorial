import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const minute = 60_000;
const day = 24 * 60 * minute;
const overlap = 10 * minute;
const window = 7 * day;
const limit = 200;
const maxPages = 10;
const text = z.string().nullish();
const rowSchema = z.object({
  form_answer_id: z.number(),
  form_id: z.number().nullish(),
  form_name: text,
  form_code: z.union([z.string(), z.number()]).nullish(),
  form_state: text,
  user_name: text,
  user_identifier: text,
  created_at: z.string(),
  updated_at: z.string(),
  latitude: z.union([z.number(), z.string()]).nullish(),
  longitude: z.union([z.number(), z.string()]).nullish(),
  answers: z.array(z.record(z.string(), z.unknown())).nullish()
});
const cursorSchema = z.object({ form_answer_id: z.number(), updated_at: z.string() });
const outputSchema = z.object({
  formAnswerId: z.number(),
  formId: z.number().nullable(),
  formName: z.string().nullable(),
  formCode: z.string().nullable(),
  formState: z.string().nullable(),
  userName: z.string().nullable(),
  userIdentifier: z.string().nullable(),
  createdAt: z.string(),
  latitude: z.number().nullable(),
  longitude: z.number().nullable(),
  answers: z.array(z.record(z.string(), z.unknown()))
});
const stateSchema = z.object({
  startedAt: z.number(),
  through: z.number(),
  seen: z.array(z.tuple([z.number(), z.number()]))
});
const coordinate = (value: number | string | null | undefined) =>
  value == null || value === '' || Number.isNaN(Number(value)) ? null : Number(value);
const iso = (time: number) => new Date(time).toISOString();

export const formSubmissionEvents = triggerGroup(spec, {
  key: 'form_submission_events',
  name: 'Form Submission Events',
  eventSchema: outputSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const now = Date.now();
      if (ctx.input.state == null)
        return { events: [], updatedState: { startedAt: now, through: now, seen: [] } };
      const state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'The saved DataScope submission checkpoint is invalid.'
      );
      const client = new Client(ctx.auth);
      // Answers V5 limits start..end to 90 days (https://dscope.github.io/docs/).
      // Older rows can no longer be emitted, so a stale checkpoint skips to the window.
      const from = Math.max(state.through - overlap, now - window);
      const seen = new Map(state.seen);
      const events: { payload: z.infer<typeof outputSchema>; idempotencyKey: string }[] = [];
      let since = `${iso(from)}|0`;
      let last = state.through;
      let complete = false;
      for (let page = 0; page < maxPages && !complete; page++) {
        const rows = parseWithServiceError(
          z.array(z.unknown()),
          await client.listAnswersSince({
            since,
            start: iso(from - day),
            end: iso(now + day),
            limit
          }),
          'DataScope returned an invalid submission list.'
        );
        for (const raw of rows) {
          const parsed = rowSchema.safeParse(raw);
          if (!parsed.success) {
            ctx.warn('datascope_submission_skipped');
            continue;
          }
          const row = parsed.data;
          const created = Date.parse(row.created_at);
          if (
            !(created >= state.startedAt && created >= now - window) ||
            seen.has(row.form_answer_id)
          )
            continue;
          seen.set(row.form_answer_id, created);
          events.push({
            idempotencyKey: String(row.form_answer_id),
            payload: {
              formAnswerId: row.form_answer_id,
              formId: row.form_id ?? null,
              formName: row.form_name ?? null,
              formCode: row.form_code == null ? null : String(row.form_code),
              formState: row.form_state ?? null,
              userName: row.user_name ?? null,
              userIdentifier: row.user_identifier ?? null,
              createdAt: row.created_at,
              latitude: coordinate(row.latitude),
              longitude: coordinate(row.longitude),
              answers: row.answers ?? []
            }
          });
        }
        const tail = cursorSchema.safeParse(rows.at(-1)).data;
        if (tail) {
          since = `${tail.updated_at}|${tail.form_answer_id}`;
          last = Math.max(last, Date.parse(tail.updated_at) || last);
        }
        complete = rows.length < limit;
      }
      return {
        events,
        updatedState: {
          startedAt: state.startedAt,
          // Late commits stay covered while the window still advances on quiet accounts.
          through: complete ? Math.max(last, now - 60 * minute) : last,
          seen: [...seen].filter(([, created]) => created >= now - window)
        }
      };
    }
  })
  .build();

export const formSubmitted = SlateTrigger.create(spec, {
  key: 'form_submitted',
  name: 'Form Submitted',
  description: 'Occurs when a new form submission reaches DataScope.'
})
  .triggerGroup(formSubmissionEvents)
  .input(outputSchema)
  .output(outputSchema)
  .eventAttributes(['formAnswerId', 'formId'])
  .matches(payload => outputSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'form.submitted',
    id: String(input.formAnswerId),
    output: input
  }))
  .build();
