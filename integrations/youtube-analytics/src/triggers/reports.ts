import {
  assertNewPageToken,
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { YouTubeAnalyticsClient } from '../lib/client';
import { youtubeAnalyticsActionScopes } from '../scopes';
import { spec } from '../spec';

const overlap = 48 * 60 * 60 * 1000;
const pageBudget = 10;
const maxReports = 2000;
const jobIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/);
const channelIdSchema = z.string().regex(/^UC[A-Za-z0-9_-]{22}$/);
const cursorSchema = z.string().min(1).max(4096);
const timestamp = z.iso.datetime({ offset: true });
const selectionSchema = z.object({
  jobId: jobIdSchema.describe('Reporting job to watch. Find jobs with Manage Reporting Jobs.')
});
const outputSchema = z.object({
  channelId: channelIdSchema,
  jobId: jobIdSchema,
  reportId: z.string().min(1).max(256),
  reportTypeId: z.string().min(1).max(256),
  startTime: timestamp,
  endTime: timestamp,
  createTime: timestamp
});
const jobSchema = z.object({
  jobId: jobIdSchema,
  name: z.string().min(1).max(100),
  reportTypeId: outputSchema.shape.reportTypeId
});
const stateSchema = z.object({
  jobId: jobIdSchema,
  channelId: channelIdSchema,
  startedAt: z.number().int().nonnegative(),
  through: z.number().int().nonnegative(),
  seen: z.array(seenEntrySchema).max(maxReports)
});
const reportSchema = outputSchema.omit({ channelId: true, reportTypeId: true });
const key = (report: z.infer<typeof outputSchema>) =>
  JSON.stringify([report.channelId, report.jobId, report.reportId]);

export const reportEvents = triggerGroup(spec, {
  key: 'bulk_reports',
  name: 'Bulk Reports',
  description: 'Watch a scheduled YouTube reporting job for newly generated reports.',
  selectionSchema,
  eventSchema: outputSchema
})
  .selectionOptions({
    jobId: {
      list: async ({ auth, input }) => {
        const cursor = parseWithServiceError(
          cursorSchema.nullish(),
          input.pageToken,
          'Invalid YouTube job list cursor.'
        );
        const client = new YouTubeAnalyticsClient({ token: auth.token });
        const page = await client.listReportingJobs({ pageToken: cursor ?? undefined });
        const jobs = parseWithServiceError(
          z.array(jobSchema),
          page.jobs,
          'YouTube returned invalid reporting jobs.'
        );
        const next = parseWithServiceError(
          cursorSchema.nullish(),
          page.nextPageToken || null,
          'YouTube returned an invalid job list cursor.'
        );
        if (next && next === cursor)
          throw createApiServiceError('YouTube repeated a job list cursor.');
        const query = input.query?.trim().toLowerCase();
        return {
          options: jobs
            .filter(
              job =>
                !query ||
                [job.jobId, job.name, job.reportTypeId].some(s =>
                  s.toLowerCase().includes(query)
                )
            )
            .map(job => ({
              value: job.jobId,
              label: job.name,
              description: job.reportTypeId
            })),
          nextPageToken: next ?? null
        };
      }
    }
  })
  .routingMatchers(async ({ auth }) => [
    { channelId: await new YouTubeAnalyticsClient({ token: auth.token }).getOwnChannelId() }
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ({ auth, input }) => {
      const { jobId } = parseWithServiceError(
        selectionSchema,
        input.selection,
        'Select an authorized YouTube reporting job.'
      );
      const now = Date.now();
      const client = new YouTubeAnalyticsClient({ token: auth.token });
      const channelId = await client.getOwnChannelId();
      const previous =
        input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              input.state,
              'The YouTube bulk-report checkpoint is invalid.'
            );
      if (previous && (previous.channelId !== channelId || previous.jobId !== jobId))
        throw createApiServiceError(
          'The YouTube bulk-report checkpoint belongs to a different job or channel.'
        );
      const job = parseWithServiceError(
        jobSchema,
        await client.getReportingJob(jobId),
        'YouTube returned invalid reporting job data.'
      );
      if (job.jobId !== jobId)
        throw createApiServiceError('YouTube returned a different reporting job.');
      if (!previous)
        return {
          events: [],
          updatedState: { channelId, jobId, startedAt: now, through: now, seen: [] }
        };

      const through = Math.max(previous.through, now);
      const cutoff = Math.max(previous.startedAt, previous.through - overlap);
      const seen = new Map(
        previous.seen.filter(entry => entry.at >= cutoff).map(entry => [entry.key, entry])
      );
      const tokens = new Set<string>();
      const events: { payload: z.infer<typeof outputSchema>; idempotencyKey: string }[] = [];
      let pageToken: string | undefined;
      let rows = 0;
      for (let page = 0; page < pageBudget; page++) {
        const result = await client.listBulkReports(jobId, {
          // createdAfter is exclusive; include records at our rounded millisecond boundary.
          createdAfter: new Date(cutoff - 1).toISOString(),
          pageToken
        });
        rows += result.reports.length;
        if (rows > maxReports)
          throw createApiServiceError(
            'The YouTube bulk-report poll exceeded its report limit.'
          );
        for (const raw of result.reports) {
          const report = parseWithServiceError(
            reportSchema,
            raw,
            'YouTube returned an invalid bulk report.'
          );
          if (
            report.jobId !== jobId ||
            Date.parse(report.startTime) >= Date.parse(report.endTime)
          )
            throw createApiServiceError(
              'YouTube returned a report for a different job or an invalid period.'
            );
          const at = Date.parse(report.createTime);
          if (at < cutoff || at > now) continue;
          const payload = { ...report, channelId, reportTypeId: job.reportTypeId };
          const idempotencyKey = key(payload);
          if (seen.has(idempotencyKey)) continue;
          seen.set(idempotencyKey, { key: idempotencyKey, at });
          events.push({ payload, idempotencyKey });
        }
        pageToken =
          parseWithServiceError(
            cursorSchema.nullish(),
            result.nextPageToken || null,
            'YouTube returned an invalid report cursor.'
          ) ?? undefined;
        if (!pageToken) {
          const nextSeen = [...seen.values()].filter(entry => entry.at >= through - overlap);
          if (nextSeen.length > maxReports)
            throw createApiServiceError(
              'The YouTube bulk-report poll exceeded its checkpoint limit.'
            );
          return {
            events,
            updatedState: {
              channelId,
              jobId,
              startedAt: previous.startedAt,
              through,
              seen: nextSeen
            }
          };
        }
        assertNewPageToken(tokens, pageToken, () =>
          createApiServiceError('YouTube repeated a bulk reports page cursor.')
        );
      }
      throw createApiServiceError(
        'The YouTube bulk-report poll could not finish within ten pages.'
      );
    }
  })
  .build();

export const bulkReportAvailable = SlateTrigger.create(spec, {
  key: 'bulk_report_available',
  name: 'Bulk Report Available'
})
  .triggerGroup(reportEvents)
  .scopes(youtubeAnalyticsActionScopes.newBulkReports)
  .input(outputSchema)
  .output(outputSchema)
  .eventAttributes(['channelId', 'jobId', 'reportId', 'reportTypeId'])
  .matches(payload => outputSchema.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'bulk_report.available', id: key(input), output: input }))
  .build();
