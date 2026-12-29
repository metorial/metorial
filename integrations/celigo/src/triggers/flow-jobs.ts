import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const id = z.string().regex(/^[a-f\d]{24}$/i);
const instant = z.iso.datetime({ offset: true });
const job = z.object({
  _id: id,
  _flowId: id,
  _integrationId: id.nullish(),
  type: z.literal('flow'),
  status: z.string().min(1),
  createdAt: instant
});
const output = z.object({
  jobId: id,
  flowId: id,
  integrationId: id.nullish(),
  status: z.string(),
  createdAt: instant
});
const millis = z.number().int().min(1).max(8_640_000_000_000_000);
const stateSchema = z.object({
  region: z.string(),
  through: millis,
  scan: z
    .object({
      end: millis,
      next: z.string().min(1).max(4096).optional(),
      before: millis.optional()
    })
    .optional()
});
// The Jobs reference returns up to 1001 newest-first rows and pages older ones by createdAt_lte.
// https://developer.celigo.com/api/api-reference/monitoring/jobs
const fullPage = 1000;
const match = (token: string, region: string) => ({
  credential: createHash('sha256')
    .update(JSON.stringify([region, token.trim()]))
    .digest('hex')
});

// https://developer.celigo.com/api/api-reference/monitoring/jobs
export const flowJobs = triggerGroup(spec, {
  key: 'flow_jobs',
  name: 'Flow Jobs',
  description: 'Watch new parent jobs created for Celigo flow runs.',
  eventSchema: output
})
  .routingMatchers(async ({ auth, config }) => [
    match(auth.token, new Client(auth, config).region)
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ({ auth, config, input }) => {
      const client = new Client(auth, config);
      const binding = { region: client.region };
      const params = (from: number, to: number) => ({
        type: 'flow',
        createdAt_gte: new Date(from).toISOString(),
        createdAt_lte: new Date(to).toISOString()
      });
      const now = Date.now();
      if (input.state == null) {
        await client.list('jobs', params(now, now));
        return { events: [], updatedState: { ...binding, through: now } };
      }
      const state = parseWithServiceError(
        stateSchema,
        input.state,
        'Invalid Celigo job checkpoint.'
      );
      if (state.region !== binding.region)
        throw createApiServiceError(
          'The Celigo job checkpoint belongs to a different region.'
        );
      const end = state.scan?.end ?? Math.min(now - 120_000, state.through + 3_600_000);
      if (end <= state.through) return { events: [] };
      const from = state.through + 1;
      let before = state.scan?.before ?? end;
      let next = state.scan?.next;
      const pageUrls = new Set(next === undefined ? [] : [next]);
      const jobs = new Map<string, z.infer<typeof output>>();
      let more = true;
      for (let page = 0; page < 4 && more; page++) {
        const result = await client.list('jobs', params(from, before), next);
        let last = before;
        for (const raw of result.items) {
          const row = parseWithServiceError(
            job,
            raw,
            'Celigo returned an invalid parent flow job.'
          );
          const created = Date.parse(row.createdAt);
          if (created <= state.through || created > end)
            throw createApiServiceError(
              'Celigo returned a flow job outside the requested window.'
            );
          last = created;
          jobs.set(row._id, {
            jobId: row._id,
            flowId: row._flowId,
            integrationId: row._integrationId,
            status: row.status,
            createdAt: row.createdAt
          });
        }
        next = result.nextPageUrl;
        if (next) {
          if (pageUrls.has(next))
            throw createApiServiceError('Celigo job pagination repeated a link.');
          pageUrls.add(next);
        } else if (result.items.length < fullPage) {
          more = false;
        } else {
          // A full page without a Link header. Continue from the last record, not the minimum,
          // so an older job listed out of order cannot move the bound past unread jobs. The
          // bound is inclusive: jobs sharing that millisecond are read again and deduplicated.
          before = last < before ? last : before - 1;
          more = before >= from;
        }
      }
      return {
        events: [...jobs.values()].map(payload => ({
          payload,
          idempotencyKey: payload.jobId
        })),
        updatedState: more
          ? { ...state, scan: { end, before, next } }
          : { ...binding, through: end }
      };
    }
  })
  .build();

export const flowJobCreated = SlateTrigger.create(spec, {
  key: 'flow_job_created',
  name: 'Flow Job Created',
  description:
    'Runs when Celigo creates a job for a flow run. Status reflects the job when read.'
})
  .triggerGroup(flowJobs)
  .input(output)
  .output(output)
  .eventAttributes(['jobId', 'flowId', 'integrationId', 'status'])
  .matches(payload => output.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'flow_job.created', id: input.jobId, output: input }))
  .build();
