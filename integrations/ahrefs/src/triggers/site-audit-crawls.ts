import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { spec } from '../spec';

const projectId = z.string().regex(/^[1-9]\d*$/);
const terminal = z.enum(['Completed', 'Stopped', 'Error']);
const selectionSchema = z.object({
  projectId: projectId.describe(
    'Project ID from Get Site Audit (projects report). Use a scheduled crawl project.'
  )
});
const responseSchema = z.object({
  healthscores: z
    .array(
      z.object({
        project_id: projectId,
        project_name: z.string(),
        date: z.string().nullable(),
        status: z.enum(['Completed', 'Stopped', 'Error', 'In_progress']).nullable()
      })
    )
    .length(1)
});
const checkpointSchema = z.object({
  projectId,
  through: z.iso.datetime().nullable()
});
const eventSchema = z.object({
  projectId,
  projectName: z.string(),
  finishedAt: z.iso.datetime(),
  status: terminal
});
const eventId = (event: z.infer<typeof eventSchema>) =>
  `${event.projectId}:${event.finishedAt}`;
const gmtDate = z
  .string()
  .transform(value => {
    const iso = value.replace(' ', 'T');
    return /(?:Z|[+-]\d{2}:\d{2})$/.test(iso) ? iso : `${iso}Z`;
  })
  .pipe(z.iso.datetime({ offset: true }))
  .refine(value => Number.isFinite(Date.parse(value)))
  .transform(value => new Date(value).toISOString());

// Project Health Scores includes private site URLs and audit metrics. Do not
// pass the unprojected response, or fetch errors that may contain it, to the SDK tracer.
const readProjectCrawlStatus = async (id: string, token: string): Promise<unknown> => {
  const url = new URL('https://api.ahrefs.com/v3/site-audit/projects');
  url.searchParams.set('project_id', id);

  let response: Response;
  try {
    response = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(30_000)
    });
  } catch {
    throw createApiServiceError('Could not request the Ahrefs Site Audit project.');
  }
  if (!response.ok || response.redirected) {
    await response.body?.cancel().catch(() => undefined);
    throw createApiServiceError('Ahrefs could not return the selected Site Audit project.');
  }
  try {
    return await response.json();
  } catch {
    throw createApiServiceError('Ahrefs returned an invalid Site Audit response.');
  }
};

export const siteAuditCrawls = triggerGroup(spec, {
  key: 'site_audit_crawls',
  name: 'Site Audit Crawls',
  description: 'Watch an existing project for newly ended scheduled Site Audit crawls.',
  selectionSchema,
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { projectId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select an Ahrefs Site Audit project.'
      );
      const saved =
        ctx.input.state === null
          ? null
          : parseWithServiceError(
              checkpointSchema,
              ctx.input.state,
              'Invalid Ahrefs audit checkpoint.'
            );
      const { healthscores } = parseWithServiceError(
        responseSchema,
        await readProjectCrawlStatus(projectId, ctx.auth.token),
        'Ahrefs did not return exactly one accessible Site Audit project.'
      );
      const row = healthscores[0]!;
      if (row.project_id !== projectId)
        throw createApiServiceError('Ahrefs returned a different Site Audit project.');
      const finishedAt =
        row.date === null
          ? null
          : parseWithServiceError(
              gmtDate,
              row.date,
              'Ahrefs returned an invalid crawl finish date.'
            );

      const status = terminal.safeParse(row.status);
      const previous = saved?.projectId === projectId ? saved : null;
      if (!previous)
        return {
          events: [],
          // A crawl still in progress must not be marked as already seen.
          updatedState: { projectId, through: status.success ? finishedAt : null }
        };

      if (
        !finishedAt ||
        !status.success ||
        (previous.through && Date.parse(finishedAt) <= Date.parse(previous.through))
      )
        return { events: [] };
      const payload = {
        projectId,
        projectName: row.project_name,
        finishedAt,
        status: status.data
      };
      return {
        events: [{ payload, idempotencyKey: eventId(payload) }],
        updatedState: { projectId, through: finishedAt }
      };
    }
  })
  .routingMatchers(async ctx => [
    {
      credentialId: createHash('sha256').update(`ahrefs-audit:${ctx.auth.token}`).digest('hex')
    }
  ])
  .build();

export const siteAuditCrawlEnded = SlateTrigger.create(spec, {
  key: 'site_audit_crawl_ended',
  name: 'Site Audit Crawl Ended',
  description: 'A new scheduled crawl completed, stopped, or ended with an error.'
})
  .triggerGroup(siteAuditCrawls)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['projectId', 'status'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ({ input }) => ({
    type: 'site_audit.crawl.ended',
    id: eventId(input),
    output: input
  }))
  .build();
