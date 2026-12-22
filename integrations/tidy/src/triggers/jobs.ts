import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const jobSchema = z.looseObject({
  id: z.union([z.string(), z.number()]),
  status: z.string().min(1),
  address_id: z.union([z.string(), z.number()]).nullish(),
  service_type_key: z.string().nullish(),
  url: z.string().nullish(),
  current_start_datetime: z
    .looseObject({ date: z.string().nullish(), time: z.string().nullish() })
    .nullish()
});
const listSchema = z.looseObject({ data: z.array(z.unknown()) });
const eventSchema = z.object({ previousStatus: z.string().nullable(), job: jobSchema });
const stateSchema = z.object({
  statuses: z.record(z.string(), z.string()),
  // Set while a long job list is being read over several polls.
  offset: z.number().optional(),
  baseline: z.boolean().optional()
});
const requestBudget = 400;

export let jobEvents = triggerGroup(spec, {
  key: 'job_events',
  name: 'Job Events',
  eventSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let state =
        ctx.input.state == null
          ? undefined
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved TIDY job checkpoint is invalid.'
            );
      let client = new Client(ctx.auth);
      // Jobs are paged with limit and offset. Stop once a page adds nothing new.
      let jobs = new Map<string, z.infer<typeof jobSchema>>();
      let offset = state?.offset ?? 0;
      let added = true;
      for (let requests = 0; added && requests < requestBudget; requests++) {
        let { data } = parseWithServiceError(
          listSchema,
          await client.listJobs({ limit: 100, offset }),
          'TIDY returned an invalid job list.'
        );
        let before = jobs.size;
        for (let row of data) {
          let job = jobSchema.safeParse(row);
          if (job.success) jobs.set(String(job.data.id), job.data);
        }
        added = jobs.size > before;
        offset += data.length;
      }
      if (added) ctx.warn('tidy_jobs_continue_next_poll');
      // Until the first full read finishes, unseen jobs are existing ones.
      let baseline = state ? (state.baseline ?? false) : true;
      let statuses = { ...state?.statuses };
      let events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      for (let [id, job] of jobs) {
        let previousStatus = statuses[id] ?? null;
        statuses[id] = job.status;
        if (!state || previousStatus === job.status || (baseline && previousStatus === null))
          continue;
        let start = job.current_start_datetime;
        events.push({
          payload: { previousStatus, job },
          idempotencyKey: `${id}:${previousStatus ?? 'new'}:${job.status}:${start?.date}T${start?.time}`
        });
      }
      let progress = added ? { offset, ...(baseline ? { baseline } : {}) } : {};
      return { events, updatedState: { statuses, ...progress } };
    }
  })
  .build();

export let jobStatusChanged = SlateTrigger.create(spec, {
  key: 'job_status_changed',
  name: 'Job Status Changed'
})
  .triggerGroup(jobEvents)
  .input(eventSchema)
  .output(
    z.object({
      jobId: z.string(),
      status: z.string().describe('For example scheduled, in_progress, completed or failed'),
      previousStatus: z.string().nullable().describe('Null when the job is new'),
      addressId: z.string().nullable(),
      serviceTypeKey: z.string().nullable(),
      startDate: z.string().nullable(),
      startTime: z.string().nullable(),
      url: z.string().nullable()
    })
  )
  .matches(() => true)
  .map(async ({ input: { job, previousStatus } }) => ({
    type: `job.${job.status}`,
    id: `${job.id}:${previousStatus ?? 'new'}:${job.status}`,
    output: {
      jobId: String(job.id),
      status: job.status,
      previousStatus,
      addressId: job.address_id == null ? null : String(job.address_id),
      serviceTypeKey: job.service_type_key ?? null,
      startDate: job.current_start_datetime?.date ?? null,
      startTime: job.current_start_datetime?.time ?? null,
      url: job.url ?? null
    }
  }))
  .build();
