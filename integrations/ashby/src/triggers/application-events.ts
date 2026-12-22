import { createHash } from 'node:crypto';
import {
  assertNewPageToken,
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { AshbyClient } from '../lib/client';
import { credential } from '../lib/contracts';
import { spec } from '../spec';

const pageSize = 100;
const maxPages = 10;
const settlementMs = 60_000;
const maxWindowMs = 3_600_000;
const binding = (token: string) => ({
  keyFingerprint: createHash('sha256')
    .update('ashby-application-events\0')
    .update(credential(token))
    .digest('hex')
});
const checkpoint = z
  .object({
    version: z.literal(1),
    through: z.number().int().nonnegative(),
    retryThrough: z.number().int().nonnegative().optional()
  })
  .refine(
    state =>
      state.retryThrough === undefined ||
      (state.retryThrough > state.through && state.retryThrough - state.through <= maxWindowMs)
  );
const application = z.object({
  id: z.uuid(),
  candidate: z.object({ id: z.uuid() }),
  job: z.object({ id: z.uuid() }),
  createdAt: z.iso.datetime()
});
const page = z.object({
  success: z.literal(true),
  results: z.array(application).max(pageSize),
  moreDataAvailable: z.boolean(),
  nextCursor: z.string().min(1).nullish()
});
const output = z.object({
  applicationId: z.uuid(),
  candidateId: z.uuid(),
  jobId: z.uuid(),
  createdAt: z.iso.datetime()
});
const eventSchema = output.extend({ kind: z.literal('application.created') });
const pollingError = (message: string) =>
  createApiServiceError(message, { reason: 'ashby_application_polling' });

const readWindow = async (
  client: AshbyClient,
  createdAfter: number,
  createdBefore: number
) => {
  const seenCursors = new Set<string>();
  const events = new Map<
    string,
    { payload: z.infer<typeof eventSchema>; idempotencyKey: string }
  >();
  let cursor: string | undefined;
  for (let count = 0; count < maxPages; count++) {
    const response = parseWithServiceError(
      page,
      await client.post('/application.list', {
        limit: pageSize,
        createdAfter,
        createdBefore,
        ...(cursor === undefined ? {} : { cursor })
      }),
      'Ashby returned an invalid application page.'
    );
    for (const row of response.results) {
      const created = Date.parse(row.createdAt);
      if (!Number.isFinite(created) || created < createdAfter || created > createdBefore)
        throw pollingError(
          'Ashby returned an application outside the requested creation window.'
        );
      events.set(row.id, {
        idempotencyKey: row.id,
        payload: {
          kind: 'application.created',
          applicationId: row.id,
          candidateId: row.candidate.id,
          jobId: row.job.id,
          createdAt: row.createdAt
        }
      });
    }
    if (!response.moreDataAvailable) return [...events.values()];
    if (!response.nextCursor)
      throw pollingError('Ashby did not return a cursor for the remaining application pages.');
    assertNewPageToken(seenCursors, response.nextCursor, () =>
      pollingError('Ashby repeated an application page cursor.')
    );
    cursor = response.nextCursor;
  }
  // Only a valid, still-incomplete scan can be retried with a smaller window.
  return null;
};

export const applicationEvents = triggerGroup(spec, {
  key: 'application_events',
  name: 'Application Events',
  description: 'Detects new application records visible to the connected Ashby API key.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const now = Date.now();
      if (ctx.input.state == null)
        return { events: [], updatedState: { version: 1, through: now } };
      const saved = parseWithServiceError(
        checkpoint,
        ctx.input.state,
        'The saved Ashby application checkpoint is invalid.'
      );
      const createdAfter = saved.through + 1;
      let createdBefore = Math.min(
        now - settlementMs,
        saved.retryThrough ?? saved.through + maxWindowMs
      );
      if (createdAfter > createdBefore) return { events: [] };

      const client = new AshbyClient(ctx.auth);
      for (let attempt = 0; attempt < 2; attempt++) {
        const events = await readWindow(client, createdAfter, createdBefore);
        if (events !== null)
          return {
            events,
            updatedState: { version: 1, through: createdBefore }
          };
        if (createdAfter === createdBefore)
          throw pollingError(
            'One millisecond of Ashby application activity exceeded the pagination limit and was not committed.'
          );
        createdBefore = createdAfter + Math.floor((createdBefore - createdAfter) / 2);
      }
      // Limit each poll to two scans; retain only a smaller retry bound, never partial events.
      return { events: [], updatedState: { ...saved, retryThrough: createdBefore } };
    }
  })
  .routingMatchers(async ctx => [binding(ctx.auth.token)])
  .build();

export const applicationCreated = SlateTrigger.create(spec, {
  key: 'application_created',
  name: 'Application Created'
})
  .triggerGroup(applicationEvents)
  .input(eventSchema)
  .output(output)
  .eventAttributes(['applicationId', 'candidateId', 'jobId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { kind, ...value } }) => ({
    type: kind,
    id: value.applicationId,
    output: value
  }))
  .build();
