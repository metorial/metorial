import {
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const eventSchema = z.object({
  documentId: z.string(),
  title: z.string().nullable(),
  completedAt: z.string(),
  testMode: z.boolean().nullable(),
  signers: z.array(z.object({ name: z.string().nullable(), email: z.string().nullable() }))
});
const checkpoint = z.object({
  userId: z.string(),
  started: z.number(),
  through: z.number(),
  seen: z.array(seenEntrySchema)
});
const activities = z.array(z.object({ type: z.string(), createdAt: z.string() }));
const extra = z.object({
  testMode: z.boolean().nullish().catch(null),
  signers: z
    .array(z.object({ name: z.string().nullish(), email: z.string().nullish() }))
    .nullish()
    .catch(null)
});
const overlap = 60 * 60_000;
const pageSize = 50;
const maxPages = 10;

export const completedDocuments = triggerGroup(spec, {
  key: 'completed_documents',
  name: 'Completed Documents',
  description: 'Checks for documents completed anywhere in the Signaturely account.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const client = new Client({ token: ctx.auth.token });
      const { id: userId } = await client.getUser();
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'Invalid Signaturely completion checkpoint.'
            );
      const now = Date.now();
      if (saved?.userId !== userId) {
        return {
          events: [],
          updatedState: { userId, started: now, through: now, seen: [] }
        };
      }
      const since = Math.max(saved.started, saved.through - overlap);
      const seen = new Map(saved.seen.map(entry => [entry.key, entry]));
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      for (let page = 1; ; page++) {
        const { items } = await client.listDocuments({
          page,
          limit: pageSize,
          status: 'completed',
          orderingKey: 'updatedAt',
          orderingDirection: 'DESC'
        });
        let reachedOld = false;
        for (const doc of items) {
          const updated = Date.parse(doc.updatedAt ?? '');
          if (Number.isNaN(updated)) continue;
          if (updated < since) {
            reachedOld = true;
            continue;
          }
          if (seen.has(doc.id)) continue;
          let rows: unknown;
          try {
            rows = await client.listDocumentActivities(doc.id);
          } catch (error) {
            if (getUpstreamErrorStatus(error) !== 404) throw error;
            ctx.warn('signaturely_activity_unavailable');
            continue;
          }
          const parsed = activities.safeParse(rows);
          if (!parsed.success) {
            ctx.warn('signaturely_activity_unreadable');
            continue;
          }
          // Renaming or moving an old document also changes updatedAt.
          const completed = Math.max(
            ...parsed.data.filter(r => r.type === 'complete').map(r => Date.parse(r.createdAt))
          );
          if (!Number.isFinite(completed) || completed < since) continue;
          const more = extra.safeParse(doc);
          seen.set(doc.id, { key: doc.id, at: now });
          events.push({
            idempotencyKey: `${userId}:${doc.id}`,
            payload: {
              documentId: doc.id,
              title: doc.title ?? doc.name ?? null,
              completedAt: new Date(completed).toISOString(),
              testMode: more.data?.testMode ?? null,
              signers: (more.data?.signers ?? []).map(s => ({
                name: s.name ?? null,
                email: s.email ?? null
              }))
            }
          });
        }
        if (reachedOld || items.length < pageSize) break;
        if (page === maxPages) {
          ctx.warn('signaturely_completed_window_truncated');
          break;
        }
      }
      return {
        events: events.reverse(),
        updatedState: {
          userId,
          started: saved.started,
          through: now,
          seen: [...seen.values()].filter(entry => entry.at >= now - 2 * overlap)
        }
      };
    }
  })
  .routingMatchers(async ctx => [
    { userId: (await new Client({ token: ctx.auth.token }).getUser()).id }
  ])
  .build();

export const anyDocumentCompleted = SlateTrigger.create(spec, {
  key: 'any_document_completed',
  name: 'Any Document Completed',
  description: 'Any document in the account was completed by all signers.'
})
  .triggerGroup(completedDocuments)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['documentId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'document.completed',
    id: input.documentId,
    output: input
  }))
  .build();
