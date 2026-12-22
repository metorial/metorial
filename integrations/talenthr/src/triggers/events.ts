import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const overlap = 5 * 60_000;
const text = z.string().nullish();
const person = z.looseObject({
  id: z.number().int(),
  first_name: text,
  last_name: text,
  email: text
});
const candidate = person.extend({ created_at: z.string(), phone: text });
const employee = person.extend({
  hire_date: text,
  job_title: text,
  department: text,
  location: text,
  employment_status_name: text,
  reports_to_employee_id: z.number().nullish()
});
const eventSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('candidate'), record: candidate }),
  z.object({ kind: z.literal('employee'), record: employee })
]);
const stateSchema = z.object({
  newest: z.number(),
  candidates: z.array(z.tuple([z.number(), z.number()])),
  employees: z.array(z.number())
});
// The provider omits a time zone, so these values are only compared with each other.
const timestamp = (value: string) => Date.parse(`${value.replace(' ', 'T')}Z`);

// https://apidocs.talenthr.io/
export const hrActivity = triggerGroup(spec, {
  key: 'hr_activity',
  name: 'HR Activity',
  description: 'Watch for new job candidates and employees.',
  eventSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid TalentHR poll state.'
            );
      const client = new Client(ctx.auth);
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];

      const from = state ? state.newest - overlap : 0;
      const candidates = new Map(state?.candidates);
      let newest = state?.newest ?? 0;
      for (let page = 0; ; page++) {
        if (page >= 20) {
          ctx.warn('talenthr_candidates_truncated');
          break;
        }
        const rows = parseWithServiceError(
          z.array(z.unknown()),
          await client.listEventRows('/ats-applicants', page * 100),
          'TalentHR returned an invalid candidate list.'
        );
        let reachedOld = false;
        for (const value of rows) {
          const parsed = candidate.safeParse(value);
          const at = parsed.success ? timestamp(parsed.data.created_at) : Number.NaN;
          if (!parsed.success || Number.isNaN(at)) {
            ctx.warn('talenthr_candidate_skipped');
            continue;
          }
          const record = parsed.data;
          if (at < from) reachedOld = true;
          if (at < from || candidates.has(record.id)) continue;
          candidates.set(record.id, at);
          newest = Math.max(newest, at);
          if (state)
            events.push({
              idempotencyKey: `candidate:${record.id}`,
              payload: { kind: 'candidate', record }
            });
        }
        // The first poll only needs the newest records.
        if (!state || reachedOld || rows.length < 100) break;
      }

      const employees = new Set(state?.employees);
      for (let page = 0; ; page++) {
        if (page >= 200) {
          ctx.warn('talenthr_directory_truncated');
          break;
        }
        const rows = parseWithServiceError(
          z.array(z.unknown()),
          await client.listEventRows('/directory', page * 100),
          'TalentHR returned an invalid directory.'
        );
        for (const value of rows) {
          const parsed = employee.safeParse(value);
          if (!parsed.success) {
            ctx.warn('talenthr_employee_skipped');
            continue;
          }
          const record = parsed.data;
          if (employees.has(record.id)) continue;
          employees.add(record.id);
          if (state)
            events.push({
              idempotencyKey: `employee:${record.id}`,
              payload: { kind: 'employee', record }
            });
        }
        if (rows.length < 100) break;
      }

      return {
        events,
        updatedState: {
          newest,
          candidates: [...candidates].filter(([, at]) => at >= newest - overlap),
          employees: [...employees]
        }
      };
    }
  })
  .build();

const personOutput = z.object({
  firstName: z.string().nullable(),
  lastName: z.string().nullable(),
  email: z.string().nullable()
});
const mapPerson = (record: z.infer<typeof person>) => ({
  firstName: record.first_name ?? null,
  lastName: record.last_name ?? null,
  email: record.email ?? null
});

export const candidateCreated = SlateTrigger.create(spec, {
  key: 'candidate_created',
  name: 'Candidate Created',
  description: 'Runs when a new job candidate appears.'
})
  .triggerGroup(hrActivity)
  .input(z.object({ kind: z.literal('candidate'), record: candidate }))
  .output(
    personOutput.extend({
      candidateId: z.number(),
      phone: z.string().nullable(),
      createdAt: z.string()
    })
  )
  .eventAttributes(['candidateId'])
  .matches(value => eventSchema.safeParse(value).data?.kind === 'candidate')
  .map(async ({ input }) => ({
    type: 'candidate.created',
    id: String(input.record.id),
    output: {
      ...mapPerson(input.record),
      candidateId: input.record.id,
      phone: input.record.phone ?? null,
      createdAt: input.record.created_at
    }
  }))
  .build();

export const employeeAdded = SlateTrigger.create(spec, {
  key: 'employee_added',
  name: 'Employee Added',
  description: 'Runs when a new employee appears in the directory.'
})
  .triggerGroup(hrActivity)
  .input(z.object({ kind: z.literal('employee'), record: employee }))
  .output(
    personOutput.extend({
      employeeId: z.number(),
      hireDate: z.string().nullable(),
      jobTitle: z.string().nullable(),
      department: z.string().nullable(),
      location: z.string().nullable(),
      employmentStatus: z.string().nullable(),
      managerEmployeeId: z.number().nullable()
    })
  )
  .eventAttributes(['employeeId', 'department', 'location'])
  .matches(value => eventSchema.safeParse(value).data?.kind === 'employee')
  .map(async ({ input }) => ({
    type: 'employee.added',
    id: String(input.record.id),
    output: {
      ...mapPerson(input.record),
      employeeId: input.record.id,
      hireDate: input.record.hire_date ?? null,
      jobTitle: input.record.job_title ?? null,
      department: input.record.department ?? null,
      location: input.record.location ?? null,
      employmentStatus: input.record.employment_status_name ?? null,
      managerEmployeeId: input.record.reports_to_employee_id ?? null
    }
  }))
  .build();
