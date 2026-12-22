import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const pageSize = 100;
const maxPages = 10;
const monitoredPages = 50;
const id = z.string().min(1).max(128);
const status = z.string().trim().min(1).max(128);
const timestamp = z.iso.datetime({ offset: true });
const eventSchema = z.object({
  type: z.enum(['modeling_request.created', 'modeling_request.status_changed']),
  eventId: z.string(),
  requestId: id,
  sku: z.string().nullable(),
  title: z.string().nullable(),
  status,
  previousStatus: status.nullable(),
  createdAt: timestamp,
  observedAt: timestamp
});
const observedEvents = z
  .array(z.object({ payload: eventSchema, idempotencyKey: z.string() }))
  .max(2 * pageSize * monitoredPages);
const requestPairs = z.array(z.tuple([id, status])).max(pageSize * monitoredPages);
const continuation = z.object({
  startedAt: z.int().nonnegative(),
  nextPage: z.int().min(2).max(monitoredPages),
  total: z.int().nonnegative(),
  pages: z.int().positive(),
  anchorIds: z.array(id).min(1).max(pageSize),
  requests: requestPairs,
  events: observedEvents
});
const checkpoint = z.object({
  checkedAt: z.int().nonnegative().nullable(),
  requests: requestPairs,
  // Omitted on checkpoint versions before resumable scans.
  scan: continuation.optional()
});
const requestSchema = z.object({ id, attributes: z.object({ status, createdAt: timestamp }) });
const pageSchema = z.object({
  page: z.int().positive(),
  total_pages: z.int().nonnegative(),
  total_records: z.int().nonnegative()
});

export const modelingRequestEvents = triggerGroup(spec, {
  key: 'modeling_requests',
  name: 'Modeling Requests',
  eventSchema
})
  .routingMatchers(async ({ auth }) => [
    { credentialScope: createHash('sha256').update(auth.token).digest('base64url') }
  ])
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      const { auth, input } = ctx;
      const state = parseWithServiceError(
        checkpoint.nullish(),
        input.state,
        'The saved Modelry modeling request checkpoint is invalid.'
      );
      const now = Date.now();
      if (state?.checkedAt != null && now < state.checkedAt) return { events: [] };
      const client = new Client(auth);
      const checkedAt = state?.checkedAt ?? null;
      const completedRequests = state?.requests ?? [];
      const previous = new Map(completedRequests);
      let scan = state?.scan;
      const readPage = async (page: number) => {
        const result = await client.listModelingRequests(
          { page, perPage: pageSize, sortBy: ['created_at', 'desc'] },
          true
        );
        const meta = parseWithServiceError(
          pageSchema,
          result.meta,
          'Modelry did not return valid modeling request pagination.'
        );
        if (
          meta.page !== page ||
          result.data.length > pageSize ||
          (page < meta.total_pages && result.data.length === 0)
        ) {
          throw createApiServiceError(
            'The Modelry modeling request list changed during pagination.'
          );
        }
        return { result, meta };
      };

      let remaining = maxPages;
      if (scan) {
        const anchor = await readPage(scan.nextPage - 1).catch(error => {
          if (getUpstreamErrorStatus(error) === 404) return null;
          throw error;
        });
        remaining--;
        if (
          !anchor ||
          scan.total !== anchor.meta.total_records ||
          scan.pages !== anchor.meta.total_pages ||
          JSON.stringify(scan.anchorIds) !==
            JSON.stringify(anchor.result.data.map(row => row.id))
        ) {
          ctx.warn({
            message: 'Modelry modeling request pagination changed; restarting the open scan.',
            reason: 'modelry_request_scan_restarted'
          });
          scan = undefined;
        }
      }

      const startedAt = scan?.startedAt ?? now;
      const current = new Map(scan?.requests);
      const events = [...(scan?.events ?? [])];
      let total = scan?.total;
      let pages = scan?.pages;
      let nextPage = scan?.nextPage ?? 1;
      let anchorIds: string[] = [];
      for (; remaining > 0; remaining--) {
        const page = nextPage;
        const { result, meta } = await readPage(page);
        if (
          (total !== undefined && total !== meta.total_records) ||
          (pages !== undefined && pages !== meta.total_pages)
        ) {
          ctx.warn({
            message: 'Modelry modeling request pagination changed; discarding the open scan.',
            reason: 'modelry_request_scan_restarted'
          });
          return { events: [], updatedState: { checkedAt, requests: completedRequests } };
        }
        total = meta.total_records;
        pages = meta.total_pages;
        anchorIds = [];

        for (const row of result.data) {
          const item = parseWithServiceError(
            requestSchema,
            row,
            'Modelry returned a modeling request without a valid ID, status, or creation date.'
          );
          const requestId = item.id;
          if (current.has(requestId)) {
            throw createApiServiceError(
              'Modelry repeated a modeling request during pagination.'
            );
          }
          anchorIds.push(requestId);
          const next = item.attributes.status;
          const before = previous.get(requestId);
          const createdAt = item.attributes.createdAt;
          current.set(requestId, next);
          if (checkedAt === null) continue;
          const created = Date.parse(createdAt);
          const emit = (
            type: z.infer<typeof eventSchema>['type'],
            version: unknown[],
            previousStatus: string | null
          ) => {
            const eventId = JSON.stringify([type, requestId, ...version]);
            events.push({
              idempotencyKey: eventId,
              payload: {
                type,
                eventId,
                requestId,
                sku: row.attributes.sku ?? null,
                title: row.attributes.title ?? null,
                status: next,
                previousStatus,
                createdAt,
                observedAt: new Date(now).toISOString()
              }
            });
          };
          if (created >= checkedAt && created < startedAt) {
            emit('modeling_request.created', [createdAt], null);
          }
          if (before !== undefined && before !== next) {
            emit('modeling_request.status_changed', [checkedAt, next], before);
          }
        }
        if (page >= Math.min(meta.total_pages, monitoredPages)) {
          if (current.size !== Math.min(total, pageSize * monitoredPages)) {
            throw createApiServiceError(
              'Modelry returned an incomplete modeling request list.'
            );
          }
          if (meta.total_pages > monitoredPages) {
            ctx.warn({
              message:
                'Modelry modeling request status is watched for the newest 5,000 requests.',
              reason: 'modelry_request_history_outside_window'
            });
          }
          return { events, updatedState: { checkedAt: startedAt, requests: [...current] } };
        }
        nextPage++;
      }
      return {
        events: [],
        updatedState: {
          checkedAt,
          requests: completedRequests,
          scan: {
            startedAt,
            nextPage,
            total,
            pages,
            anchorIds,
            requests: [...current],
            events
          }
        }
      };
    }
  })
  .build();

const trigger = (key: string, name: string, type: z.infer<typeof eventSchema>['type']) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(modelingRequestEvents)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['requestId', 'status'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return event.success && event.data.type === type;
    })
    .map(async ({ input }) => ({ type: input.type, id: input.eventId, output: input }))
    .build();

export const modelingRequestCreated = trigger(
  'modeling_request_created',
  'Modeling Request Created',
  'modeling_request.created'
);
export const modelingRequestStatusChanged = trigger(
  'modeling_request_status_changed',
  'Modeling Request Status Changed',
  'modeling_request.status_changed'
);
