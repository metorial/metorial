import { createHash } from 'node:crypto';
import {
  assertNewPageToken,
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { RevAIClient } from '../lib/client';
import { spec } from '../spec';

const pageSize = 1000;
const pageBudget = 10;
const lookback = 7 * 24 * 60 * 60 * 1000;
const visibilityLag = 2 * 60 * 1000;
const id = z.string().min(1);
const timestamp = z.iso.datetime({ offset: true });
const status = z.enum(['transcribed', 'completed', 'complete', 'failed']);
const output = z.object({
  jobId: id,
  status,
  createdOn: timestamp,
  completedOn: timestamp.optional(),
  failure: z.string().optional(),
  failureDetail: z.string().optional(),
  durationSeconds: z.number().optional()
});
const row = output.extend({
  status: z.string().min(1),
  completedOn: timestamp.nullish().transform(value => value ?? undefined)
});
const stateSchema = z.object({
  credentialScope: z.string(),
  through: z.number().int().nonnegative(),
  startedAt: z.number().int().nonnegative().optional(),
  failed: z.array(id).optional()
});
const scope = (token: string) => createHash('sha256').update(token).digest('base64url');
const error = (message: string) =>
  createApiServiceError(message, { reason: 'rev_ai_polling_error' });

type Loader = (client: RevAIClient, cursor?: string) => Promise<unknown>;
const makeJobEvents = (
  family: string,
  name: string,
  success: z.infer<typeof status>,
  load: Loader,
  paged = true
) => {
  const keys = (job: z.infer<typeof output>) => `${family}:${job.jobId}:${job.status}`;
  const group = triggerGroup(spec, {
    key: `${family}_events`,
    name: `${name} Events`,
    description: `Watch recent Rev AI ${name.toLowerCase()} jobs for completion or failure.`,
    eventSchema: output
  })
    .routingMatchers(async ctx => [{ credentialScope: scope(ctx.auth.token) }])
    .polling({
      intervalSeconds: 900,
      pollEvents: async ctx => {
        const now = Date.now();
        const through = now - visibilityLag;
        const credentialScope = scope(ctx.auth.token);
        const saved =
          ctx.input.state == null
            ? null
            : parseWithServiceError(
                stateSchema,
                ctx.input.state,
                'The saved Rev AI polling checkpoint is invalid.'
              );
        if (!saved || saved.credentialScope !== credentialScope) {
          return {
            events: [],
            updatedState: { credentialScope, through: now, startedAt: now }
          };
        }
        if (through <= saved.through) return { events: [] };
        const start = now - lookback;
        if (saved.through < start) ctx.warn('rev_ai_polling_outage_exceeds_lookback');
        const client = new RevAIClient({ token: ctx.auth.token });
        const events = new Map<
          string,
          { payload: z.infer<typeof output>; idempotencyKey: string }
        >();
        const cursors = new Set<string>();
        const startedAt = saved.startedAt ?? saved.through;
        const reported = new Set(saved.failed);
        const failed: string[] = [];
        let cursor: string | undefined;
        for (let page = 0; page < pageBudget; page++) {
          const rows = parseWithServiceError(
            z.array(row),
            await load(client, cursor),
            'Rev AI returned an invalid job list.'
          );
          let foundOlder = false;
          for (const job of rows) {
            if (Date.parse(job.createdOn) < start) {
              foundOlder = true;
              continue;
            }
            if (job.status !== success && job.status !== 'failed') continue;
            if (job.completedOn) {
              const completed = Date.parse(job.completedOn);
              if (completed <= saved.through || completed > through) continue;
            } else {
              if (job.status !== 'failed')
                throw error('Rev AI omitted the completion time of a finished job.');
              // Failed jobs can lack a completion time, so remember the reported ones.
              failed.push(job.jobId);
              if (reported.has(job.jobId) || Date.parse(job.createdOn) < startedAt) continue;
            }
            const event = { ...job, status: job.status };
            const key = keys(event);
            events.set(key, { payload: event, idempotencyKey: key });
          }
          // Paged job lists are ordered by submission, not by completion.
          if (rows.length < pageSize || foundOlder) {
            return {
              events: [...events.values()],
              updatedState: { credentialScope, through, startedAt, failed }
            };
          }
          if (!paged) break;
          cursor = rows.at(-1)?.jobId;
          assertNewPageToken(cursors, cursor, () =>
            error('Rev AI repeated a job list cursor.')
          );
        }
        throw error(
          'The Rev AI job list exceeded the polling budget; its checkpoint was not advanced.'
        );
      }
    })
    .build();
  const triggers = ([success, 'failed'] as const).map(result =>
    SlateTrigger.create(spec, {
      key: `${family}_${result === 'failed' ? 'failed' : 'completed'}`,
      name: `${name} ${result === 'failed' ? 'Failed' : 'Completed'}`,
      description: `A recent Rev AI ${name.toLowerCase()} job ${result === 'failed' ? 'failed' : 'completed'}.`
    })
      .triggerGroup(group)
      .input(output)
      .output(output)
      .eventAttributes(['jobId', 'status'])
      .matches(value => {
        const parsed = output.safeParse(value);
        return parsed.success && parsed.data.status === result;
      })
      .map(async ctx => ({
        type: `${family}.${ctx.input.status}`,
        id: keys(ctx.input),
        output: ctx.input
      }))
      .build()
  );
  return { group, triggers };
};

const families = [
  makeJobEvents('transcription', 'Transcription', 'transcribed', (client, startingAfter) =>
    client.listTranscriptionJobs({ limit: pageSize, startingAfter })
  ),
  makeJobEvents(
    'sentiment_analysis',
    'Sentiment Analysis',
    'completed',
    (client, startingAfter) =>
      client.listSentimentAnalysisJobs({ limit: pageSize, startingAfter })
  ),
  makeJobEvents('topic_extraction', 'Topic Extraction', 'completed', (client, startingAfter) =>
    client.listTopicExtractionJobs({ limit: pageSize, startingAfter })
  ),
  makeJobEvents(
    'language_identification',
    'Language Identification',
    'completed',
    (client, startingAfter) =>
      client.listLanguageIdentificationJobs({ limit: pageSize, startingAfter })
  ),
  makeJobEvents(
    'custom_vocabulary',
    'Custom Vocabulary',
    'complete',
    async client =>
      (await client.listCustomVocabularies({ limit: pageSize })).map(
        ({ vocabularyId, ...job }) => ({
          ...job,
          jobId: vocabularyId
        })
      ),
    false
  )
];

export const jobTriggerGroups = families.map(({ group }) => group);
export const jobTriggers = families.flatMap(({ triggers }) => triggers);
