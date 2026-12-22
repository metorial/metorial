import {
  assertNewPageToken,
  buildApiServiceError,
  createApiServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { SpeechToTextClient } from '../lib/client';
import { googleCloudSpeechActionScopes } from '../scopes';
import { spec } from '../spec';

const MAX_PAGES = 20;
const PAGE_SIZE = 100;
// Well above the 2,000 operations one poll can report.
const MAX_SEEN = 5000;
const OVERLAP_MS = 30 * 60 * 1000;
const timestamp = z.iso.datetime({ offset: true });
const operationName = z
  .string()
  .regex(
    /^projects\/[A-Za-z0-9][A-Za-z0-9_.:-]*\/locations\/[A-Za-z0-9][A-Za-z0-9_.-]*\/operations\/[A-Za-z0-9_.-]+$/
  );
const errorSchema = z.object({
  code: z.number().int().optional(),
  message: z.string().optional()
});
const outputSchema = z.object({
  operationName,
  recognizer: z.string().min(1).optional(),
  status: z.enum(['succeeded', 'failed']),
  createdAt: timestamp.optional(),
  completedAt: timestamp,
  error: errorSchema.optional()
});
const pageSchema = z.object({
  operations: z
    .array(
      z.object({
        name: z.string().min(1),
        done: z.boolean().optional(),
        metadata: z
          .object({
            createTime: timestamp.optional(),
            updateTime: timestamp.optional(),
            batchRecognizeRequest: z
              .object({ recognizer: z.string().min(1).optional() })
              .optional(),
            batchRecognizeMetadata: z.record(z.string(), z.unknown()).optional()
          })
          .optional(),
        response: z.object({ '@type': z.string().optional() }).optional(),
        error: errorSchema.optional()
      })
    )
    .max(PAGE_SIZE)
    .optional(),
  nextPageToken: z.string().optional()
});
const stateSchema = z.object({
  scope: z.string(),
  startedAt: z.number().int(),
  checkpoint: z.number().int(),
  seen: z.array(seenEntrySchema).max(MAX_SEEN),
  resume: z.object({ pageToken: z.string(), scanStartedAt: z.number().int() }).optional()
});
const identity = (config: { projectId: string; region: string }) => ({
  projectId: config.projectId,
  location: config.region
});
// Raw API-key auth has neither of the OAuth fields and cannot call this API.
const hasOAuth = (auth: { refreshToken?: string; expiresAt?: string }) =>
  Boolean(auth.refreshToken || auth.expiresAt);
const invalid = (message: string) =>
  createApiServiceError(message, {
    reason: 'google_cloud_speech_batch_poll_invalid'
  });
const eventId = (name: string) => `${name}:completed`;

export const batchTranscriptionEvents = triggerGroup(spec, {
  key: 'batch_transcription_events',
  name: 'Batch Transcription Events',
  description:
    'Watch completed Speech-to-Text v2 batch transcriptions in the connected project and location.',
  eventSchema: outputSchema
})
  .routingMatchers(async ctx => (hasOAuth(ctx.auth) ? [identity(ctx.config)] : []))
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      if (!hasOAuth(ctx.auth)) return { events: [] };
      const client = new SpeechToTextClient({
        ...ctx.config,
        token: ctx.auth.token,
        regionalEndpoint: true
      });
      const scope = JSON.stringify(identity(ctx.config));
      const now = Date.now();
      const saved = stateSchema.safeParse(ctx.input.state);
      if (ctx.input.state != null && !saved.success)
        throw invalid('The saved transcription polling state is invalid.');
      const previous = saved.success && saved.data.scope === scope ? saved.data : undefined;
      const startedAt = previous?.startedAt ?? now;
      const resume = previous?.resume;
      const scanStartedAt =
        resume?.scanStartedAt ?? Math.max(previous?.checkpoint ?? now, now);
      const cutoff = Math.max(startedAt, (previous?.checkpoint ?? now) - OVERLAP_MS);
      const seen = new Map((previous?.seen ?? []).map(entry => [entry.key, entry]));
      const tokens = new Set<string>();
      const events: { payload: z.infer<typeof outputSchema>; idempotencyKey: string }[] = [];
      let pageToken = resume?.pageToken;

      for (let i = 0; i < MAX_PAGES; i++) {
        let response: unknown;
        try {
          response = await client.listOperations({
            pageSize: PAGE_SIZE,
            pageToken,
            // Required to list v2 operations:
            // https://docs.cloud.google.com/speech-to-text/docs/operations
            filter: 'is_v2(name)',
            exactLocation: true
          });
        } catch (error) {
          const failure = buildApiServiceError(error, {
            providerLabel: 'Google Cloud Speech',
            operation: 'list operations',
            reason: 'google_cloud_speech_batch_poll_api_error'
          });
          if (i > 0 || !resume || failure.data.upstreamStatus !== 400) throw failure;
          // The saved page token is no longer accepted: scan the list again.
          ctx.warn('google_cloud_speech_batch_poll_page_token_reset');
          pageToken = undefined;
          continue;
        }
        const page = pageSchema.safeParse(response);
        if (!page.success)
          throw invalid('Google Cloud Speech returned an invalid operations page.');
        for (const operation of page.data.operations ?? []) {
          if (!operation.done) continue;
          const metadata = operation.metadata;
          const batchResponse =
            operation.response?.['@type'] ===
            'type.googleapis.com/google.cloud.speech.v2.BatchRecognizeResponse';
          if (
            !metadata?.batchRecognizeRequest &&
            !metadata?.batchRecognizeMetadata &&
            !batchResponse
          )
            continue;
          if (!metadata?.updateTime || !operationName.safeParse(operation.name).success) {
            ctx.warn('google_cloud_speech_batch_poll_operation_skipped');
            continue;
          }
          const endedAt = Date.parse(metadata.updateTime);
          if (endedAt <= cutoff || endedAt > now) continue;
          if (operation.name.split('/')[3] !== ctx.config.region) {
            throw invalid(
              'Google Cloud Speech returned a batch operation outside the connected location.'
            );
          }
          if (!operation.error && !batchResponse) {
            ctx.warn('google_cloud_speech_batch_poll_operation_skipped');
            continue;
          }
          const idempotencyKey = eventId(operation.name);
          const key = seenEntryKey(idempotencyKey);
          if (seen.has(key)) continue;
          seen.set(key, { key, at: endedAt });
          events.push({
            idempotencyKey,
            payload: {
              operationName: operation.name,
              recognizer: metadata.batchRecognizeRequest?.recognizer,
              status: operation.error ? 'failed' : 'succeeded',
              createdAt: metadata.createTime,
              completedAt: metadata.updateTime,
              error: operation.error
            }
          });
        }

        pageToken = page.data.nextPageToken || undefined;
        // The first check only records the start time.
        if (!pageToken || !previous) {
          pageToken = undefined;
          break;
        }
        assertNewPageToken(tokens, pageToken, () =>
          invalid('Google Cloud Speech repeated an operations page token.')
        );
      }

      // A longer list is resumed on the next check; the checkpoint moves once it is exhausted.
      const checkpoint = pageToken ? (previous?.checkpoint ?? now) : scanStartedAt;
      return {
        events,
        updatedState: {
          scope,
          startedAt,
          checkpoint,
          seen: pruneSeenEntries(seen.values(), {
            cutoff: checkpoint - OVERLAP_MS,
            maxEntries: MAX_SEEN,
            onOverflow: () => ctx.warn('google_cloud_speech_batch_poll_seen_overflow')
          }),
          ...(pageToken ? { resume: { pageToken, scanStartedAt } } : {})
        }
      };
    }
  })
  .build();

export const batchTranscriptionCompleted = SlateTrigger.create(spec, {
  key: 'batch_transcription_completed',
  name: 'Batch Transcription Completed',
  description: 'A Speech-to-Text v2 batch transcription operation succeeded or failed.'
})
  .scopes(googleCloudSpeechActionScopes.getOperation)
  .triggerGroup(batchTranscriptionEvents)
  .input(outputSchema)
  .output(outputSchema)
  .eventAttributes(['operationName', 'recognizer', 'status'])
  .matches(value => outputSchema.safeParse(value).success)
  .map(async ctx => ({
    type: 'batch_transcription.completed',
    id: eventId(ctx.input.operationName),
    output: ctx.input
  }))
  .build();
