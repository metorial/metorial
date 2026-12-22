import { parseWithServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { apiOrigin, invalid } from '../lib/helpers';
import { spec } from '../spec';

const second = 1_000;
const hour = 3_600_000;
const pageLimit = 20;
const secondBoundary = z.number().int().nonnegative().multipleOf(second);
const checkpoint = z
  .object({
    version: z.literal(1),
    apiServerUrl: z.string(),
    companyId: z.string(),
    through: secondBoundary,
    pending: z.object({ end: secondBoundary, probeThrough: secondBoundary }).optional()
  })
  .refine(
    ({ through, pending }) =>
      !pending ||
      (pending.probeThrough > through &&
        pending.probeThrough <= pending.end &&
        pending.end - through <= hour)
  );
const rowSchema = z.object({
  userId: z.string().min(1),
  startDate: z.string(),
  seqNumber: z.union([z.string().regex(/^\d+$/), z.number().int().nonnegative()]),
  lastModifiedDateTime: z.string()
});
const output = z.object({
  userId: z.string().min(1),
  startDate: z.iso.date(),
  sequenceNumber: z.string().regex(/^\d+$/),
  lastModifiedAt: z.iso.datetime()
});
const eventSchema = output.extend({
  entity: z.literal('EmpJob'),
  id: z.string()
});
const timestamp = (value: string, dateOnly = false) => {
  const odata = /^\/Date\((-?\d+)(?:[+-]\d{4})?\)\/$/.exec(value);
  const iso =
    dateOnly && /^\d{4}-\d{2}-\d{2}(?:T00:00:00(?:\.0+)?Z?)?$/.test(value)
      ? `${value.slice(0, 10)}T00:00:00Z`
      : z.iso.datetime({ offset: true }).safeParse(value).data;
  const stamp = odata ? Number(odata[1]) : iso ? Date.parse(iso) : Number.NaN;
  if (!Number.isSafeInteger(stamp) || !Number.isFinite(new Date(stamp).getTime()))
    throw invalid('SAP returned an invalid EmpJob date or last-modified timestamp.');
  return stamp;
};
const identity = (auth: { apiServerUrl: string; companyId: string }) => ({
  apiServerUrl: apiOrigin(auth.apiServerUrl),
  companyId: auth.companyId
});

export const jobRecordEvents = triggerGroup(spec, {
  key: 'job_record_events',
  name: 'Employee Job Record Events',
  description:
    'Detects changes to Employee Central Job Information records visible to the connected account.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const binding = identity(ctx.auth);
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'The saved SAP job record checkpoint is invalid.'
            );
      if (
        saved &&
        (saved.companyId !== binding.companyId || saved.apiServerUrl !== binding.apiServerUrl)
      )
        throw invalid(
          'The saved SAP job record checkpoint belongs to a different company or API server.'
        );
      const now = Math.floor(Date.now() / second) * second;
      if (!saved)
        return { events: [], updatedState: { version: 1, ...binding, through: now } };
      const end = saved.pending?.end ?? Math.min(now - 60_000, saved.through + hour);
      const through = saved.pending?.probeThrough ?? end;
      const width = through - saved.through;
      if (width <= 0) return { events: [] };
      const client = new Client(ctx.auth);
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      const visitedLinks = new Set<string>();
      const seen = new Set<string>();
      let nextPage: string | undefined;
      for (let page = 0; page < pageLimit; page++) {
        const result = await client.listJobRecordChanges(
          new Date(saved.through),
          new Date(through),
          nextPage
        );
        for (const raw of result.results) {
          const row = parseWithServiceError(
            rowSchema,
            raw,
            'SAP did not return the EmpJob keys and last-modified timestamp. Check Job Information permissions.'
          );
          const modified = timestamp(row.lastModifiedDateTime);
          // Effective-dated queries can return rows outside the requested modification window.
          if (modified <= saved.through || modified > through) continue;
          const startDate = new Date(timestamp(row.startDate, true))
            .toISOString()
            .slice(0, 10);
          const sequenceNumber = BigInt(row.seqNumber).toString();
          const lastModifiedAt = new Date(modified).toISOString();
          const id = JSON.stringify([
            binding.apiServerUrl,
            binding.companyId,
            row.userId,
            startDate,
            sequenceNumber,
            lastModifiedAt
          ]);
          if (seen.has(id)) continue;
          seen.add(id);
          events.push({
            payload: {
              entity: 'EmpJob',
              id,
              userId: row.userId,
              startDate,
              sequenceNumber,
              lastModifiedAt
            },
            idempotencyKey: id
          });
        }
        if (!result.nextLink) {
          return {
            events,
            updatedState: {
              version: 1,
              ...binding,
              through,
              ...(through < end
                ? { pending: { end, probeThrough: Math.min(end, through + width * 2) } }
                : {})
            }
          };
        }
        if (visitedLinks.has(result.nextLink))
          throw invalid('SAP repeated the same job record continuation.');
        visitedLinks.add(result.nextLink);
        nextPage = result.nextLink;
      }
      if (width === second)
        throw invalid(
          'A one-second SAP job record change window exceeded 20 pages. No changes were committed. Review the Job Information target population and contact support if the window still cannot complete.'
        );
      // Discard the partial snapshot and retry the oldest half of the same closed window.
      // Save only the probe bounds; these do not acknowledge any rows or retain a skiptoken.
      ctx.warn({
        message: 'SAP job record window exceeded the page budget; retrying a smaller window.'
      });
      return {
        events: [],
        updatedState: {
          version: 1,
          ...binding,
          through: saved.through,
          pending: {
            end,
            probeThrough: saved.through + Math.floor(width / second / 2) * second
          }
        }
      };
    }
  })
  .routingMatchers(async ctx => [identity(ctx.auth)])
  .build();

export const jobRecordChanged = SlateTrigger.create(spec, {
  key: 'employee_job_record_changed',
  name: 'Employee Job Record Changed'
})
  .triggerGroup(jobRecordEvents)
  .input(eventSchema)
  .output(output)
  .eventAttributes(['userId', 'startDate'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { id, entity: _entity, ...value } }) => ({
    id,
    type: 'employee.job_record_changed',
    output: value
  }))
  .build();
