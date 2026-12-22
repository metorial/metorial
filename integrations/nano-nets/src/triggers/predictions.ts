import { createHash } from 'node:crypto';
import { parseWithServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { NanonetsClient } from '../lib/client';
import { nanonetsServiceError } from '../lib/errors';
import { spec } from '../spec';

const DAY_MS = 86_400_000;
const LOOKBACK_DAYS = 3;
const MAX_PAGES = 10_000;
const modelIdSchema = z.uuid();
const daySchema = z.number().int().nonnegative();
const selectionSchema = z.object({
  modelId: modelIdSchema.describe('OCR model ID copied from My Models in Nanonets.')
});
const outputSchema = z.object({
  modelId: modelIdSchema,
  pageId: z.uuid(),
  requestFileId: z.uuid().optional(),
  uploadDay: daySchema.describe('UTC upload day, counted from January 1, 1970.')
});
const eventSchema = outputSchema.extend({ kind: z.literal('prediction_available') });
const stateSchema = z.object({
  modelId: modelIdSchema,
  day: daySchema,
  seen: z.array(z.tuple([z.uuid(), daySchema])).max(MAX_PAGES)
});

// https://docs.nanonets.com/reference/ocrmodellistpredictionfiles
// `id` identifies a page; multiple pages can share the same `request_file_id`.
const pageSchema = z.object({
  id: z.uuid(),
  model_id: modelIdSchema,
  day_since_epoch: daySchema,
  request_file_id: z.uuid().nullish()
});
const listSchema = z.object({
  moderated_images_count: z.number().int().nonnegative(),
  unmoderated_images_count: z.number().int().nonnegative(),
  moderated_images: z
    .array(pageSchema)
    .max(MAX_PAGES)
    .nullish()
    .transform(rows => rows ?? []),
  unmoderated_images: z
    .array(pageSchema)
    .max(MAX_PAGES)
    .nullish()
    .transform(rows => rows ?? [])
});
const eventId = (modelId: string, pageId: string) => `nanonets:${modelId}:${pageId}`;

export const predictionEvents = triggerGroup(spec, {
  key: 'prediction_events',
  name: 'OCR Prediction Events',
  description: 'Watch an OCR model for newly available page predictions.',
  selectionSchema,
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { modelId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a Nanonets OCR model to watch.'
      );
      const prior =
        ctx.input.state === null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid Nanonets polling state.'
            );
      const day = Math.floor(Date.now() / DAY_MS);
      if (prior && (prior.modelId !== modelId || prior.day > day)) {
        throw nanonetsServiceError(
          'The prediction checkpoint does not match the watched model or date.'
        );
      }
      // After a long outage, resume with the current window instead of failing forever.
      const stale = !!prior && day - prior.day > LOOKBACK_DAYS;
      if (stale) ctx.warn('nanonets_prediction_checkpoint_gap');

      // Include the previous scan's complete window on rollover; retain only
      // the current window afterward. Tomorrow as the upper bound includes today.
      const start = (prior && !stale ? prior.day : day) - LOOKBACK_DAYS + 1;
      const keepFrom = day - LOOKBACK_DAYS + 1;
      const rows = parseWithServiceError(
        listSchema,
        await new NanonetsClient(ctx.auth.token).getAllPredictions(modelId, start, day + 1),
        'Nanonets returned an invalid or oversized prediction list.'
      );
      if (
        rows.moderated_images.length !== rows.moderated_images_count ||
        rows.unmoderated_images.length !== rows.unmoderated_images_count ||
        rows.moderated_images_count + rows.unmoderated_images_count > MAX_PAGES
      ) {
        throw nanonetsServiceError(
          'The Nanonets prediction list is incomplete or exceeds 10,000 pages.'
        );
      }
      const seen = new Map(prior?.seen);
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      for (const page of [...rows.moderated_images, ...rows.unmoderated_images]) {
        if (
          page.model_id !== modelId ||
          page.day_since_epoch < start ||
          page.day_since_epoch > day
        ) {
          throw nanonetsServiceError(
            'Nanonets returned a prediction outside the selected model or date range.'
          );
        }
        if (seen.has(page.id)) continue;
        seen.set(page.id, page.day_since_epoch);
        if (prior) {
          events.push({
            payload: {
              kind: 'prediction_available',
              modelId,
              pageId: page.id,
              requestFileId: page.request_file_id ?? undefined,
              uploadDay: page.day_since_epoch
            },
            idempotencyKey: eventId(modelId, page.id)
          });
        }
      }
      const retained = [...seen].filter(([, uploadDay]) => uploadDay >= keepFrom);
      if (retained.length > MAX_PAGES) {
        throw nanonetsServiceError('The Nanonets prediction checkpoint exceeds 10,000 pages.');
      }
      return { events, updatedState: { modelId, day, seen: retained } };
    }
  })
  // The prediction API has no account identity field. Do not expose the API key.
  .routingMatchers(async ctx => [
    { credentialFingerprint: createHash('sha256').update(ctx.auth.token).digest('hex') }
  ])
  .build();

export const predictionAvailable = SlateTrigger.create(spec, {
  key: 'prediction_available',
  name: 'OCR Page Prediction Available',
  description: 'A processed page appears for the first time in the selected OCR model.'
})
  .triggerGroup(predictionEvents)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['modelId', 'pageId', 'requestFileId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { kind: _kind, ...output } }) => ({
    type: 'prediction.available',
    id: eventId(output.modelId, output.pageId),
    output
  }))
  .build();
