import { createHash } from 'node:crypto';
import { SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { SpeechToTextClient } from '../lib/client';
import { azureSpeechServiceError } from '../lib/errors';
import { spec } from '../spec';

const pageSize = 100;
const pagesPerPoll = 20;
const settlingMs = 15 * 60 * 1000;
const maxWindowMs = 60 * 60 * 1000;
const timestamp = z.iso.datetime({ offset: true });
const terminal = z.enum(['Succeeded', 'Failed']);
const outputSchema = z.object({
  transcriptionId: z.uuid(),
  region: z.string(),
  displayName: z.string(),
  locale: z.string(),
  status: terminal,
  createdAt: timestamp,
  finishedAt: timestamp
});
// https://learn.microsoft.com/en-us/rest/api/speechtotext/transcriptions/list?view=rest-speechtotext-2025-10-15
const pageSchema = z.object({
  values: z
    .array(
      z.object({
        self: z.url(),
        displayName: z.string(),
        locale: z.string(),
        status: z.enum(['Succeeded', 'Failed', 'NotStarted', 'Running']),
        createdDateTime: timestamp,
        lastActionDateTime: timestamp
      })
    )
    .max(pageSize),
  '@nextLink': z.url().nullish()
});
const epoch = z.number().int().min(0).max(8_640_000_000_000_000);
const checkpoint = z
  .object({
    resource: z.string(),
    from: epoch,
    continuation: z
      .object({ to: epoch, skip: z.number().int().positive().max(2_147_483_647) })
      .optional()
  })
  .refine(value => !value.continuation || value.continuation.to > value.from);
const identity = (token: string, region: string) => ({
  // Speech resource keys are resource-scoped; the data-plane API does not expose
  // a resource identity endpoint. Keep a fingerprint, never the key.
  resource: createHash('sha256')
    .update(JSON.stringify([region, token]))
    .digest('hex'),
  region
});
const eventId = (value: z.infer<typeof outputSchema>) =>
  `${value.region}:${value.transcriptionId}:${value.status}:${Date.parse(value.finishedAt)}`;

export const batchTranscriptionEvents = triggerGroup(spec, {
  key: 'batch_transcription_events',
  name: 'Batch Transcription Events',
  description:
    'Watch completed and failed batch transcription jobs in the connected Speech resource.',
  eventSchema: outputSchema
})
  .routingMatchers(async ({ auth, config }) => [
    identity(auth.token, config.region.toLowerCase())
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { auth, config, input } = ctx;
      const region = config.region.toLowerCase();
      const { resource } = identity(auth.token, region);
      const client = new SpeechToTextClient({ token: auth.token, region });
      const saved = checkpoint.safeParse(input.state);
      if (input.state != null && !saved.success) {
        throw azureSpeechServiceError(
          'The saved batch transcription polling state is invalid.'
        );
      }
      if (!saved.success || saved.data.resource !== resource) {
        return { events: [], updatedState: { resource, from: Date.now() } };
      }
      const { from, continuation } = saved.data;
      const to = continuation?.to ?? Math.min(Date.now() - settlingMs, from + maxWindowMs);
      if (to <= from) return { events: [] };
      const origin = `https://${region}.api.cognitive.microsoft.com`;
      const path = '/speechtotext/transcriptions';
      const filter = `lastActionDateTime ge ${new Date(from).toISOString()} and lastActionDateTime lt ${new Date(to).toISOString()} and (status eq 'Succeeded' or status eq 'Failed')`;
      let skip = continuation?.skip ?? 0;
      const events = new Map<string, z.infer<typeof outputSchema>>();
      const result = () =>
        [...events].map(([idempotencyKey, payload]) => ({ idempotencyKey, payload }));
      for (let pageNumber = 0; pageNumber < pagesPerPoll; pageNumber++) {
        const page = pageSchema.safeParse(
          await client.listTranscriptions({ skip, top: pageSize, filter })
        );
        if (!page.success)
          throw azureSpeechServiceError(
            'Azure returned an invalid batch transcriptions page.'
          );
        for (const job of page.data.values) {
          const self = new URL(job.self);
          const id = z
            .uuid()
            .safeParse(
              self.pathname.startsWith(`${path}/`)
                ? self.pathname.slice(path.length + 1)
                : null
            );
          // A resource-specific or regional URL can identify a job. Do not fetch it.
          if (!id.success || self.protocol !== 'https:' || self.username || self.password) {
            throw azureSpeechServiceError('Azure returned an invalid batch transcription ID.');
          }
          const at = Date.parse(job.lastActionDateTime);
          if (at < from || at >= to || job.status === 'NotStarted' || job.status === 'Running')
            continue;
          const payload = {
            transcriptionId: id.data,
            region,
            displayName: job.displayName,
            locale: job.locale,
            status: job.status,
            createdAt: job.createdDateTime,
            finishedAt: job.lastActionDateTime
          };
          events.set(eventId(payload), payload);
        }
        const link = page.data['@nextLink'];
        if (!link) return { events: result(), updatedState: { resource, from: to } };
        const next = new URL(link);
        const nextSkip = skip + page.data.values.length;
        if (
          next.origin !== origin ||
          next.username ||
          next.password ||
          next.pathname !== path ||
          next.searchParams.getAll('skip').length !== 1 ||
          next.searchParams.get('skip') !== String(nextSkip) ||
          nextSkip <= skip ||
          nextSkip > 2_147_483_647
        ) {
          throw azureSpeechServiceError(
            'Azure returned an invalid batch transcriptions continuation.'
          );
        }
        skip = nextSkip;
      }
      ctx.warn('azure_speech_batch_poll_continuation');
      return {
        events: result(),
        updatedState: { resource, from, continuation: { to, skip } }
      };
    }
  })
  .build();

export const batchTranscriptionFinished = SlateTrigger.create(spec, {
  key: 'batch_transcription_finished',
  name: 'Batch Transcription Finished',
  description: 'An Azure Speech batch transcription succeeded or failed.'
})
  .triggerGroup(batchTranscriptionEvents)
  .input(outputSchema)
  .output(outputSchema)
  .eventAttributes(['transcriptionId', 'region', 'status', 'locale'])
  .matches(value => outputSchema.safeParse(value).success)
  .map(async ({ input }) => ({
    type:
      input.status === 'Succeeded'
        ? 'batch_transcription.succeeded'
        : 'batch_transcription.failed',
    id: eventId(input),
    output: input
  }))
  .build();
