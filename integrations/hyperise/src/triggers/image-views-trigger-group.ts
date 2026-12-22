import {
  createApiServiceError,
  isApiErrorRecord,
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const overlap = 60 * 60 * 1000;
const identifier = z.union([z.string().min(1), z.number().int()]).transform(String);
const impression = z
  .object({
    id: identifier.nullish(),
    impression_id: identifier.nullish(),
    processed_at: z.iso.datetime({ offset: true }),
    business_name: z.string().nullish()
  })
  .passthrough();
const eventSchema = z.object({
  impressionId: z.string(),
  templateHash: z.string(),
  processedAt: z.string(),
  businessName: z.string().nullish(),
  impression
});
const selectionSchema = z.object({
  templateHash: z.string().trim().min(1).describe('Image template to watch.')
});
const checkpoint = z.object({
  templateHash: z.string(),
  accountId: z.string(),
  startedAt: z.number().int(),
  through: z.number().int(),
  seen: z.array(seenEntrySchema)
});

const readData = (value: unknown) =>
  isApiErrorRecord(value) && 'data' in value ? value.data : value;
const accountIdFor = async (client: Client) =>
  parseWithServiceError(
    z.object({ id: identifier }),
    readData(await client.getCurrentUser()),
    'Hyperise returned an invalid account identity.'
  );
const canonicalize = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!isApiErrorRecord(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map(key => [key, canonicalize(value[key])])
  );
};
const eventId = (row: Pick<z.infer<typeof eventSchema>, 'templateHash' | 'impressionId'>) =>
  JSON.stringify([row.templateHash, row.impressionId]);

export const imageViews = triggerGroup(spec, {
  key: 'image_views',
  name: 'Image Views',
  description: 'Watch personalized views for a selected Hyperise image template.',
  selectionSchema,
  eventSchema
})
  .selectionOptions({
    templateHash: {
      list: async ctx => {
        if (ctx.input.pageToken != null) {
          throw createApiServiceError('Invalid Hyperise template picker page token.');
        }
        const client = new Client(ctx.auth);
        const templates = parseWithServiceError(
          z.array(z.object({ image_hash: z.string().min(1), name: z.string() })),
          readData(await client.listTemplates()),
          'Hyperise returned an invalid image template list.'
        );
        const query = ctx.input.query?.trim().toLowerCase();
        return {
          options: templates
            .filter(
              row => !query || `${row.name} ${row.image_hash}`.toLowerCase().includes(query)
            )
            .map(row => ({ value: row.image_hash, label: row.name || row.image_hash })),
          nextPageToken: null
        };
      }
    }
  })
  .routingMatchers(async ctx => [{ accountId: (await accountIdFor(new Client(ctx.auth))).id }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { templateHash } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a Hyperise image template to watch.'
      );
      const client = new Client(ctx.auth);
      const { id: accountId } = await accountIdFor(client);
      const now = Math.floor(Date.now() / 1000) * 1000;
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'Invalid Hyperise image view checkpoint.'
            );
      if (!saved || saved.templateHash !== templateHash || saved.accountId !== accountId) {
        return {
          events: [],
          updatedState: { accountId, templateHash, startedAt: now, through: now, seen: [] }
        };
      }
      if (now <= saved.through) return { events: [] };
      const from = Math.max(saved.startedAt, saved.through - overlap);
      const response = await client.listImageImpressions(
        templateHash,
        new Date(from - 1000).toISOString().replace('.000Z', 'Z')
      );
      const rows = parseWithServiceError(
        z.array(impression),
        readData(response),
        'Hyperise returned an invalid image impression list.'
      );
      const seen = new Map(saved.seen.map(entry => [entry.key, entry]));
      const events = [];
      for (const row of rows) {
        const at = Date.parse(row.processed_at);
        // `from` is inclusive so views stamped in the activation second are not dropped.
        if (at < from || at > now) continue;
        const payload = {
          impressionId:
            row.id ??
            row.impression_id ??
            `view-${seenEntryKey(JSON.stringify(canonicalize(row)))}`,
          templateHash,
          processedAt: row.processed_at,
          businessName: row.business_name,
          impression: row
        };
        const idempotencyKey = eventId(payload);
        const key = seenEntryKey(idempotencyKey);
        if (seen.has(key)) continue;
        seen.set(key, { key, at });
        events.push({ payload, idempotencyKey });
      }
      return {
        events,
        updatedState: {
          ...saved,
          through: now,
          seen: pruneSeenEntries(seen.values(), {
            cutoff: now - overlap,
            maxEntries: 10000,
            onOverflow: dropped =>
              ctx.warn({ reason: 'hyperise_image_views_seen_limit', dropped })
          })
        }
      };
    }
  })
  .build();

export const imageViewed = SlateTrigger.create(spec, {
  key: 'image_viewed',
  name: 'Personalized Image Viewed',
  description: 'Fires when Hyperise reports a personalized image view.'
})
  .triggerGroup(imageViews)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['templateHash'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'image.viewed', id: eventId(input), output: input }))
  .build();
