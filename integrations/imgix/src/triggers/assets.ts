import { createHash } from 'node:crypto';
import {
  assertNewPageToken,
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { ImgixClient } from '../lib/client';
import { spec } from '../spec';

const selectionSchema = z.object({
  sourceId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,200}$/)
    .describe('Asset Manager source ID. Use List Sources to find authorized sources.')
});
const maxSeconds = 8_640_000_000_000;
const seconds = z.number().int().nonnegative().safe().max(maxSeconds);
const pageLimit = 1000;
const pageBudget = 10;
const overlap = 900;
const resetGuidance =
  'No progress was saved. If retries still fail, disable this watch and create a new watch for the same source after activity slows. The new watch starts from its first successful poll and does not replay missed changes.';
const stateSchema = selectionSchema.extend({
  startedAt: seconds,
  through: seconds,
  seen: z.array(seenEntrySchema).max(2 * pageBudget * pageLimit)
});
const definitions = [
  { field: 'date_created', type: 'asset.added', key: 'asset_added', name: 'Asset Added' },
  {
    field: 'date_modified',
    type: 'asset.updated',
    key: 'asset_updated',
    name: 'Asset Updated'
  }
] as const;
const outputSchema = z.object({
  sourceId: selectionSchema.shape.sourceId,
  assetId: z.string().min(1),
  originPath: z.string().min(1),
  mediaKind: z.string().optional(),
  occurredAt: z.iso.datetime()
});
const eventSchema = outputSchema.extend({
  type: z.enum(['asset.added', 'asset.updated'])
});
const eventId = (event: z.infer<typeof eventSchema>) =>
  createHash('sha256')
    .update(JSON.stringify([event.sourceId, event.assetId, event.type, event.occurredAt]))
    .digest('hex');

// https://docs.imgix.com/en-US/apis/management/assets
export const assetEvents = triggerGroup(spec, {
  key: 'asset_events',
  name: 'Asset Manager Events',
  description: 'Detect assets added to or updated in an imgix Asset Manager source.',
  selectionSchema,
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      const { sourceId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select an imgix Asset Manager source.'
      );
      const client = new ImgixClient(ctx.auth.token);
      const now = Math.floor(Date.now() / 1000);
      if (ctx.input.state == null) {
        const probe = await client.listAssets(sourceId, { limit: 1, sort: '-date_created' });
        if (probe.data.some(row => row.attributes.date_created === undefined))
          throw createApiServiceError('The source did not return Asset Manager timestamps.');
        const start = now + 1;
        return {
          events: [],
          updatedState: { sourceId, startedAt: start, through: start, seen: [] }
        };
      }

      const saved = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'The asset watch checkpoint is invalid; recreate the watch.'
      );
      if (saved.sourceId !== sourceId || saved.startedAt > saved.through)
        throw createApiServiceError(
          'The asset checkpoint does not match the selected source.'
        );
      if (now <= saved.through) return { events: [] };

      const lower = Math.max(saved.startedAt, saved.through - overlap);
      const keep = Math.max(saved.startedAt, now - overlap);
      const seen = new Map(saved.seen.map(entry => [entry.key, entry.at]));
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      for (const { field, type } of definitions) {
        const cursors = new Set<string>();
        let cursor: string | undefined;
        let previous = Number.POSITIVE_INFINITY;
        let finished = false;
        for (let page = 0; page < pageBudget; page++) {
          const result = await client.listAssets(sourceId, {
            cursor,
            limit: pageLimit,
            sort: `-${field}`
          });
          for (const { id, attributes } of result.data) {
            const at = attributes[field];
            if (at === undefined || at > maxSeconds || at > previous)
              throw createApiServiceError(
                'imgix returned missing or unsorted asset timestamps.'
              );
            previous = at;
            if (at < lower) {
              finished = true;
              continue;
            }
            if (at >= now || (type === 'asset.updated' && attributes.date_created === at))
              continue;
            const payload = {
              type,
              sourceId,
              assetId: id,
              originPath: attributes.origin_path,
              mediaKind: attributes.media_kind,
              occurredAt: new Date(at * 1000).toISOString()
            };
            const key = eventId(payload);
            if (seen.has(key)) continue;
            seen.set(key, at);
            events.push({ payload, idempotencyKey: key });
          }
          if (finished || !result.cursor.hasMore) {
            finished = true;
            break;
          }
          if (!result.cursor.next)
            throw createApiServiceError(
              'imgix did not return an asset cursor for the next page.'
            );
          assertNewPageToken(cursors, result.cursor.next, () =>
            createApiServiceError('imgix returned a repeated asset cursor.')
          );
          cursor = result.cursor.next;
        }
        if (!finished) {
          ctx.warn('imgix_asset_poll_page_limit');
          // The asset sort changes as assets are indexed or edited. The API does
          // not promise a fixed snapshot across polls for a saved cursor.
          throw createApiServiceError(
            `The imgix asset watch reached its page limit before finishing the window. ${resetGuidance}`
          );
        }
      }
      const retained = [...seen]
        .filter(([, at]) => at >= keep)
        .map(([key, at]) => ({ key, at }));
      const updatedState = parseWithServiceError(
        stateSchema,
        { sourceId, startedAt: saved.startedAt, through: now, seen: retained },
        `The imgix asset watch exceeded its checkpoint limit. ${resetGuidance}`
      );
      return { events, updatedState };
    }
  })
  .routingMatchers(async ({ auth }) => [
    {
      imgixKey: createHash('sha256')
        .update('imgix:asset-events:')
        .update(auth.token)
        .digest('hex')
    }
  ])
  .build();

export const assetTriggers = definitions.map(({ type, key, name }) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(assetEvents)
    .input(eventSchema.extend({ type: z.literal(type) }))
    .output(outputSchema)
    .eventAttributes(['sourceId', 'assetId', 'mediaKind'])
    .matches(payload => eventSchema.safeParse(payload).data?.type === type)
    .map(async ({ input }) => {
      const { type, ...output } = input;
      return { id: eventId(input), type, output };
    })
    .build()
);
