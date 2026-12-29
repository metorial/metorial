import { createHash } from 'node:crypto';
import {
  assertNewPageToken,
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const pageSize = 100;
const maxPages = 20;
const lookback = 24 * 60 * 60;
const region = z.enum(['us', 'eu']);
const seconds = z.number().int().min(0).max(8_640_000_000_000);
const terminal = z.enum(['Completed', 'Declined', 'Revoked', 'Expired']);
const row = z.object({
  documentId: z.string().min(1),
  status: z.string().min(1),
  activityDate: seconds,
  messageTitle: z.string().nullish(),
  isDeleted: z.boolean().optional()
});
const pageSchema = z.object({
  pageDetails: z.object({
    currentPage: z.number().int().positive(),
    totalPages: z.number().int().nonnegative(),
    sortedColumn: z.string().nullish(),
    sortDirection: z.string().nullish()
  }),
  result: z.array(row).max(pageSize).nullable()
});
const stateSchema = z.object({
  region,
  activatedAt: seconds,
  seen: z.array(seenEntrySchema).max(pageSize * maxPages)
});
const eventSchema = z.object({
  region,
  documentId: z.string(),
  title: z.string().nullable(),
  status: terminal,
  activityAt: z.iso.datetime()
});
const eventKey = (event: z.infer<typeof eventSchema>) =>
  JSON.stringify([event.region, event.documentId, event.status]);

export const documents = triggerGroup(spec, {
  key: 'documents',
  name: 'Document Status Events',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const currentRegion = ctx.config.region;
      const now = Math.floor(Date.now() / 1000);
      if (ctx.input.state == null)
        return {
          events: [],
          updatedState: { region: currentRegion, activatedAt: now, seen: [] }
        };

      const saved = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'Invalid BoldSign document checkpoint.'
      );
      if (saved.region !== currentRegion || saved.activatedAt > now)
        throw createApiServiceError(
          'The document checkpoint does not match the connected BoldSign region.'
        );
      const from = Math.max(saved.activatedAt, now - lookback);
      const seen = new Map(
        saved.seen.filter(entry => entry.at >= from).map(entry => [entry.key, entry])
      );
      const client = new Client({ ...ctx.auth, region: currentRegion });
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      const pages = new Set<string>();
      let previousTime = Number.POSITIVE_INFINITY;
      let complete = false;
      for (let page = 1; page <= maxPages; page++) {
        const parsed = parseWithServiceError(
          pageSchema,
          await client.listDocuments({ page, pageSize, status: [...terminal.options] }),
          'BoldSign returned an invalid document page.'
        );
        const { pageDetails } = parsed;
        const result = parsed.result ?? [];
        if (
          pageDetails.currentPage !== page ||
          (pageDetails.sortedColumn &&
            pageDetails.sortedColumn.toLowerCase() !== 'activitydate') ||
          (pageDetails.sortDirection && pageDetails.sortDirection.toLowerCase() !== 'desc')
        )
          throw createApiServiceError(
            'BoldSign did not return the expected page sorted by recent activity.'
          );
        if (result.length) {
          assertNewPageToken(pages, JSON.stringify(result.map(item => item.documentId)), () =>
            createApiServiceError('BoldSign returned a repeated document page.')
          );
        }
        for (const item of result) {
          if (item.activityDate > previousTime)
            throw createApiServiceError(
              'BoldSign returned documents out of activity-date order.'
            );
          previousTime = item.activityDate;
          if (item.activityDate < from) {
            complete = true;
            continue;
          }
          const status = terminal.safeParse(item.status);
          if (!status.success || item.isDeleted || item.activityDate >= now) continue;
          const payload = {
            region: currentRegion,
            documentId: item.documentId,
            title: item.messageTitle ?? null,
            status: status.data,
            activityAt: new Date(item.activityDate * 1000).toISOString()
          };
          const idempotencyKey = eventKey(payload);
          const key = seenEntryKey(idempotencyKey);
          const previous = seen.get(key);
          seen.set(key, { key, at: Math.max(previous?.at ?? 0, item.activityDate) });
          if (!previous) events.push({ payload, idempotencyKey });
        }
        if (complete || page >= pageDetails.totalPages) {
          complete = true;
          break;
        }
      }
      if (!complete || seen.size > pageSize * maxPages)
        throw createApiServiceError(
          'The recent BoldSign document window exceeds the 20-page polling limit.'
        );
      return { events, updatedState: { ...saved, seen: [...seen.values()] } };
    }
  })
  // The poll is routed to its own connection; this matcher does not share state
  // across credentials or expose the credential itself.
  .routingMatchers(async ctx => [
    {
      region: ctx.config.region,
      credential: createHash('sha256')
        .update('boldsign:poll:')
        .update(ctx.auth.token)
        .digest('hex')
    }
  ])
  .build();

const definitions = [
  ['document_completed', 'Document Completed', 'Completed', 'document.completed'],
  ['document_declined', 'Document Declined', 'Declined', 'document.declined'],
  ['document_revoked', 'Document Revoked', 'Revoked', 'document.revoked'],
  ['document_expired', 'Document Expired', 'Expired', 'document.expired']
] as const;

export const documentTriggers = definitions.map(([key, name, status, type]) =>
  SlateTrigger.create(spec, {
    key,
    name,
    description: `A document with recent activity is observed in the ${status.toLowerCase()} state.`
  })
    .triggerGroup(documents)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['region', 'documentId', 'status'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return event.success && event.data.status === status;
    })
    .map(async ({ input }) => ({ type, id: eventKey(input), output: input }))
    .build()
);
