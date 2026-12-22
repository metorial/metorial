import { parseWithServiceError, SlateTrigger, triggerGroup } from '@slates/provider';
import { z } from 'zod';
import { Client } from '../lib/client';
import { jotformServiceError } from '../lib/errors';
import { spec } from '../spec';

const pageSize = 100;
const pageBudget = 4;
const second = 1000;
const windowMs = 60 * 60 * second;
const settlingMs = 2 * 60 * second;
const numericId = z.string().regex(/^[1-9]\d{0,31}$/);
const username = z.string().min(1).max(256);
const epoch = z.number().int().min(windowMs).max(8_640_000_000_000_000);
const displayedTime = z.string().regex(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
const answers = z.record(z.string(), z.unknown());
const selectionSchema = z.object({
  formId: numericId.describe('The Jotform form whose new submissions you want to watch.')
});
const formSchema = z.object({ id: numericId, title: z.string().min(1) });
const userSchema = z.object({ username });
// https://www.jotform.com/developers/api/form-submissions/
const submissionSchema = z.object({
  id: numericId,
  form_id: numericId,
  created_at: displayedTime,
  status: z.string().optional(),
  answers: answers.nullish()
});
const pageSchema = z.array(submissionSchema).max(pageSize);
const eventSchema = z.object({
  submissionId: numericId,
  formId: numericId,
  createdAt: displayedTime,
  status: z.string().optional(),
  answers
});
const envelope = z.object({ account: username, region: z.string(), submission: eventSchema });
const checkpointSchema = z
  .object({
    version: z.literal(1),
    region: z.string(),
    account: username,
    formId: numericId,
    completedThrough: epoch,
    pending: z
      .object({ until: epoch, id: numericId, direction: z.enum(['asc', 'desc']) })
      .optional()
  })
  .refine(
    value =>
      !value.pending ||
      (value.pending.until > value.completedThrough &&
        value.pending.until - value.completedThrough <= windowMs)
  );

// Jotform API timestamps use EST, independently of the account display timezone.
// https://www.jotform.com/answers/4661943-api-submission-date-is-in-what-time-zone
const asJotformTime = (time: number) =>
  new Date(time - 5 * windowMs).toISOString().slice(0, 19).replace('T', ' ');
const readAccount = async (client: Client) =>
  parseWithServiceError(
    userSchema,
    await client.getUser(),
    'Jotform returned an invalid profile.'
  ).username;
const readSubmissions = (rows: unknown) =>
  parseWithServiceError(pageSchema, rows, 'Jotform returned an invalid submission list.');
const eventKey = (region: string, account: string, event: z.infer<typeof eventSchema>) =>
  JSON.stringify([region, account, event.formId, event.submissionId]);
const inDirection = (direction: 'asc' | 'desc', id: string, before: string) =>
  direction === 'asc' ? BigInt(id) > BigInt(before) : BigInt(id) < BigInt(before);

export const formSubmissions = triggerGroup(spec, {
  key: 'form_submissions',
  name: 'Form Submissions',
  description: 'Watch new submissions to one Jotform form.',
  selectionSchema,
  eventSchema: envelope
})
  .selectionOptions({
    formId: {
      list: async ctx => {
        const client = new Client({ token: ctx.auth.token, apiDomain: ctx.config.apiDomain });
        const offset =
          ctx.input.pageToken == null
            ? 0
            : parseWithServiceError(
                z.number().int().positive(),
                ctx.input.pageToken,
                'Invalid Jotform form page token.'
              );
        const forms = parseWithServiceError(
          z.array(formSchema).max(pageSize),
          await client.listForms({ offset, limit: pageSize, orderby: 'id' }),
          'Jotform returned an invalid form list.'
        );
        const query = ctx.input.query?.trim().toLowerCase();
        return {
          options: forms
            .filter(
              form => !query || form.title.toLowerCase().includes(query) || form.id === query
            )
            .map(form => ({ value: form.id, label: form.title })),
          nextPageToken: forms.length ? offset + forms.length : null
        };
      }
    }
  })
  .routingMatchers(async ctx => [
    {
      account: await readAccount(
        new Client({ token: ctx.auth.token, apiDomain: ctx.config.apiDomain })
      ),
      region: ctx.config.apiDomain
    }
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { formId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select the Jotform form to watch.'
      );
      const region = ctx.config.apiDomain;
      const client = new Client({ token: ctx.auth.token, apiDomain: region });
      const account = await readAccount(client);
      const now = Math.floor(Date.now() / second) * second;
      if (ctx.input.state == null) {
        const form = parseWithServiceError(
          formSchema,
          await client.getForm(formId),
          'Jotform did not return the selected form.'
        );
        if (form.id !== formId)
          throw jotformServiceError('Jotform returned a different form.');
        return {
          events: [],
          updatedState: { version: 1, region, account, formId, completedThrough: now }
        };
      }

      const saved = parseWithServiceError(
        checkpointSchema,
        ctx.input.state,
        'The saved Jotform submission checkpoint is invalid.'
      );
      if (saved.region !== region || saved.account !== account || saved.formId !== formId) {
        throw jotformServiceError(
          'Re-enable the submission trigger for this Jotform account and form.'
        );
      }

      const from = saved.completedThrough;
      const until = saved.pending?.until ?? Math.min(now - settlingMs, from + windowMs);
      if (until <= from) return { events: [], updatedState: saved };

      // Jotform documents exclusive time filters and ID sorting, but not a sort direction.
      // Freeze the time range and continue in the direction observed on its first page.
      // https://www.jotform.com/answers/2621662-how-to-pull-a-date-range-using-the-api
      const lower = asJotformTime(from);
      const upper = asJotformTime(until);
      let direction = saved.pending?.direction;
      let cursor = saved.pending?.id;
      const events: { payload: z.infer<typeof envelope>; idempotencyKey: string }[] = [];
      for (let page = 0; page < pageBudget; page++) {
        const filter = {
          'created_at:gt': lower,
          'created_at:lt': asJotformTime(until + second),
          ...(cursor && direction
            ? { [`id:${direction === 'asc' ? 'gt' : 'lt'}`]: cursor }
            : {})
        };
        const rows = readSubmissions(
          await client.listFormSubmissions(formId, { filter, orderby: 'id', limit: pageSize })
        );
        if (!rows.length) {
          cursor = undefined;
          break;
        }
        const [first, next] = rows;
        if (!direction && first && next)
          direction = inDirection('asc', next.id, first.id) ? 'asc' : 'desc';
        for (const row of rows) {
          if (row.form_id !== formId || row.created_at <= lower || row.created_at > upper) {
            throw jotformServiceError(
              'Jotform returned a submission outside the selected form or time window.'
            );
          }
          if (cursor && direction && !inDirection(direction, row.id, cursor)) {
            throw jotformServiceError('Jotform returned submissions out of ID order.');
          }
          cursor = row.id;
          const submission = {
            submissionId: row.id,
            formId,
            createdAt: row.created_at,
            status: row.status,
            answers: row.answers ?? {}
          };
          events.push({
            payload: { account, region, submission },
            idempotencyKey: eventKey(region, account, submission)
          });
        }
        if (!direction) {
          // A single row cannot establish direction. Confirm there is no second row.
          const rest = readSubmissions(
            await client.listFormSubmissions(formId, {
              filter,
              orderby: 'id',
              offset: 1,
              limit: 1
            })
          );
          if (rest.length)
            throw jotformServiceError('Jotform returned an incomplete submission page.');
          cursor = undefined;
          break;
        }
      }
      const pending = cursor && direction ? { until, id: cursor, direction } : undefined;
      return {
        events,
        updatedState: { ...saved, completedThrough: pending ? from : until, pending }
      };
    }
  })
  .build();

export const submissionCreated = SlateTrigger.create(spec, {
  key: 'submission_created',
  name: 'Form Submission Created',
  description: 'A new submission appears on the selected Jotform form.'
})
  .triggerGroup(formSubmissions)
  .input(envelope)
  .output(eventSchema)
  .eventAttributes(['formId', 'submissionId', 'status'])
  .matches(payload => envelope.safeParse(payload).success)
  .map(async ({ input: { account, region, submission } }) => ({
    type: 'submission.created',
    id: eventKey(region, account, submission),
    output: submission
  }))
  .build();
