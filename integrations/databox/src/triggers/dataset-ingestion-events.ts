import {
  createApiServiceError,
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { safeId } from '../lib/models';
import { spec } from '../spec';

const date = z.iso.datetime({ offset: true });
const statusSchema = z.enum(['success', 'error']);
const pageSize = 100;
const pageBudget = 5;
const overlap = 60 * 60_000;
const maxSeen = 5000;
const instant = z.number().int().nonnegative();
const selectionSchema = z.object({
  datasetId: safeId.describe('Numeric dataset ID. Use List Datasets with API v2 to find it.'),
  accountId: safeId
    .optional()
    .describe('Account ID if the dataset belongs to a separate account.')
});
const outputSchema = z.object({
  datasetId: safeId,
  datasetName: z.string(),
  accountId: safeId.nullable(),
  ingestionId: z.uuid(),
  status: statusSchema,
  initiatedAt: date
});
const eventSchema = outputSchema.extend({ eventId: z.string().min(1) });
const ingestion = z.object({
  ingestionId: z.uuid(),
  timestamp: date,
  status: z.string().optional()
});
const checkpoint = z.object({
  datasetId: safeId,
  accountId: safeId.nullable(),
  activatedAt: instant,
  through: instant,
  scan: z.object({ through: instant, page: safeId }).optional(),
  seen: seenEntrySchema.array().max(maxSeen)
});

// https://developers.databox.com/docs/api/api.databox.com/datasets/datasets_getingestions.md
export const datasetIngestionEvents = triggerGroup(spec, {
  key: 'dataset_ingestions',
  name: 'Dataset Ingestions',
  description: 'Watch ingestion results for a selected API-managed dataset.',
  selectionSchema,
  eventSchema
})
  .routingMatchers(async ({ auth }) => {
    const { organization, id } = await new Client({
      token: auth.token,
      apiVersion: 'v2'
    }).getCurrentUser();
    return [{ organizationId: organization.id, userId: id }];
  })
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { datasetId, accountId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a Databox v2 dataset.'
      );
      const identity = { datasetId, accountId: accountId ?? null };
      const previous =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'Invalid Databox ingestion checkpoint.'
            );
      if (
        previous &&
        (previous.datasetId !== datasetId || previous.accountId !== identity.accountId)
      )
        throw createApiServiceError(
          'The Databox ingestion checkpoint belongs to a different dataset.'
        );

      const now = Date.now();
      const client = new Client({
        token: ctx.auth.token,
        apiVersion: 'v2'
      });
      const dataset = await client.getDatasetIngestionMetadata(String(datasetId), {
        accountId
      });
      if (!dataset.ingestionSupported)
        throw createApiServiceError('Select a Databox dataset that supports API ingestion.');

      const read = async (page: number) => {
        const { ingestions, pagination } = await client.listIngestions(String(datasetId), {
          accountId,
          page,
          pageSize
        });
        if (pagination.page !== page || pagination.pageSize !== pageSize)
          throw createApiServiceError('Databox returned unexpected ingestion pagination.');
        return {
          rows: parseWithServiceError(
            ingestion.array().max(pageSize),
            ingestions,
            'Invalid Databox dataset ingestion records.'
          ),
          hasNext: (page + 1) * pageSize < pagination.totalItems
        };
      };
      if (!previous) {
        await read(0);
        return {
          events: [],
          updatedState: { ...identity, activatedAt: now, through: now, seen: [] }
        };
      }

      const { activatedAt, through } = previous;
      const window = previous.scan ?? { through: Math.max(through, now), page: 0 };
      const cutoff = Math.max(activatedAt, through - overlap);
      const seen = new Map(previous.seen.map(entry => [entry.key, entry]));
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let nextPage: number | undefined = window.page;
      for (let count = 0; count < pageBudget && nextPage !== undefined; count++) {
        const { rows, hasNext } = await read(nextPage);
        nextPage = hasNext ? nextPage + 1 : undefined;
        // The API documents pagination, but not a sort order or time filter.
        // Old rows must not end the scan before every page has been visited.
        for (const row of rows) {
          const at = Date.parse(row.timestamp);
          const status = statusSchema.safeParse(row.status);
          const key = row.ingestionId.toLowerCase();
          if (
            !status.success ||
            at <= activatedAt ||
            at < cutoff ||
            at > window.through ||
            seen.has(key)
          )
            continue;
          seen.set(key, { key, at });
          const eventId = JSON.stringify([identity.accountId, datasetId, key]);
          events.push({
            idempotencyKey: eventId,
            payload: {
              ...identity,
              eventId,
              datasetName: dataset.name,
              ingestionId: key,
              status: status.data,
              initiatedAt: row.timestamp
            }
          });
        }
      }
      const completedThrough = nextPage === undefined ? window.through : through;
      return {
        events,
        updatedState: {
          ...identity,
          activatedAt,
          through: completedThrough,
          ...(nextPage === undefined
            ? {}
            : { scan: { through: window.through, page: nextPage } }),
          seen: pruneSeenEntries(seen.values(), {
            cutoff: Math.max(activatedAt, completedThrough - overlap),
            maxEntries: maxSeen,
            onOverflow: () => ctx.warn('databox_ingestion_dedup_limit')
          })
        }
      };
    }
  })
  .build();

const ingestionTrigger = (status: 'success' | 'error', key: string, name: string) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(datasetIngestionEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['datasetId', 'accountId', 'ingestionId', 'status'])
    .matches(value => {
      const parsed = eventSchema.safeParse(value);
      return parsed.success && parsed.data.status === status;
    })
    .map(async ({ input: { eventId, ...output } }) => ({
      type: `dataset_ingestion.${status === 'success' ? 'succeeded' : 'failed'}`,
      id: eventId,
      output
    }))
    .build();

export const datasetIngestionTriggers = [
  ingestionTrigger('success', 'dataset_ingestion_succeeded', 'Dataset Ingestion Succeeded'),
  ingestionTrigger('error', 'dataset_ingestion_failed', 'Dataset Ingestion Failed')
];
