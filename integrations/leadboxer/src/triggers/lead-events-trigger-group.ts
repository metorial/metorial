import {
  assertNewPageToken,
  createApiServiceError,
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { LeadBoxerClient, type LeadFilters } from '../lib/client';
import { leadNumber, leadString } from '../lib/responses';
import { spec } from '../spec';

const overlap = 60 * 60 * 1000;
// GET /v1/leads allows 30 requests a minute per account; both searches of a poll share them.
// https://developers.leadboxer.com/docs/credits-rate-limits
const requestBudget = 30;
const pageSize = 100;
const rawLead = z
  .object({
    use_id: z.union([z.string().min(1), z.number().finite()]),
    site: z.string().optional()
  })
  .passthrough();
const eventSchema = z.object({
  kind: z.enum(['created', 'activity']),
  datasetId: z.string().min(1),
  leadId: z.string().min(1),
  occurredAt: z.number().int().positive(),
  companyName: z.string().optional(),
  lead: rawLead
});
const selectionSchema = z.object({
  datasetId: z.string().trim().min(1).describe('LeadBoxer dataset to watch.')
});
const stateSchema = z.object({
  datasetId: z.string(),
  startedAt: z.number().int(),
  through: z.number().int(),
  seen: z.array(seenEntrySchema)
});
const day = (ms: number) =>
  new Date(ms).toISOString().slice(0, 10).split('-').reverse().join('/');
const eventId = (row: z.infer<typeof eventSchema>) =>
  JSON.stringify(
    row.kind === 'created'
      ? [row.datasetId, row.kind, row.leadId]
      : [row.datasetId, row.kind, row.leadId, row.occurredAt]
  );
const listDatasets = async (auth: { token: string; accountEmail?: string }) => {
  const { data } = await new LeadBoxerClient(auth).getDatasets();
  return data.map(row => {
    const id = leadString(row.datasetId);
    if (!id) throw createApiServiceError('LeadBoxer returned a dataset without an ID.');
    return { value: id, label: leadString(row.humanName) || id };
  });
};

export const leadEvents = triggerGroup(spec, {
  key: 'lead_events',
  name: 'Lead Events',
  description: 'Watch new leads and the latest lead activity in a selected LeadBoxer dataset.',
  selectionSchema,
  eventSchema
})
  .selectionOptions({
    datasetId: {
      list: async ctx => {
        if (ctx.input.pageToken != null) {
          throw createApiServiceError('Invalid LeadBoxer dataset picker page token.');
        }
        const query = ctx.input.query?.trim().toLowerCase();
        return {
          options: (await listDatasets(ctx.auth)).filter(
            row => !query || `${row.label} ${row.value}`.toLowerCase().includes(query)
          ),
          nextPageToken: null
        };
      }
    }
  })
  .routingMatchers(async ctx =>
    (await listDatasets(ctx.auth)).map(option => ({ datasetId: option.value }))
  )
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { datasetId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select an accessible LeadBoxer dataset.'
      );
      const client = new LeadBoxerClient({ ...ctx.auth, datasetId });
      const now = Date.now();
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid LeadBoxer lead checkpoint.'
            );
      if (!saved || saved.datasetId !== datasetId) {
        return {
          events: [],
          updatedState: { datasetId, startedAt: now, through: now, seen: [] }
        };
      }
      if (now <= saved.through) return { events: [] };
      // The activity endpoint exposes the most recent event on each lead, so use a window
      // extending to now; an older fixed end can hide leads whose latest activity moved past it.
      const from = Math.max(saved.startedAt, saved.through - overlap);
      const seen = new Map(saved.seen.map(entry => [entry.key, entry]));
      const events = [];
      let requests = 0;
      for (const [kind, field] of [
        ['created', 'first_session_unix_timestamp'],
        ['activity', 'eventEsTimestamp']
      ] as const satisfies readonly [string, NonNullable<LeadFilters['timeField']>][]) {
        let nextToken: string | undefined;
        const tokens = new Set<string>();
        // The first search may use half; the second gets whatever the first left.
        const ceiling = kind === 'created' ? requestBudget / 2 : requestBudget;
        for (;;) {
          // Page tokens expire before the next poll; rows are newest first, so keep those.
          if (requests >= ceiling) {
            ctx.warn({ reason: 'leadboxer_lead_page_limit', field });
            break;
          }
          requests++;
          const batch = await client.getLeads({
            limit: pageSize,
            nextToken,
            timeField: field,
            timeZone: 'UTC',
            // Widen the date range to include all of the last UTC day, even if the
            // upper boundary is exclusive. Exact millisecond filtering happens below.
            criteriaTimeFilter: `${field}|between|${day(from)}-${day(now + 86400000)}`,
            sortBy: 'lastEvent|desc'
          });
          for (const result of batch.data) {
            const row = parseWithServiceError(
              rawLead,
              result,
              'LeadBoxer returned a lead without an ID.'
            );
            if (row.site && row.site !== datasetId) {
              throw createApiServiceError(
                'LeadBoxer returned a lead from a different dataset.'
              );
            }
            const at = leadNumber(
              row[field] ?? (kind === 'activity' ? row.lastEvent : undefined)
            );
            if (at === undefined || !Number.isSafeInteger(at) || at <= 0) {
              ctx.warn({ reason: 'leadboxer_lead_without_timestamp', field });
              continue;
            }
            if (at <= saved.startedAt || at < from || at > now) continue;
            const payload = {
              kind,
              datasetId,
              leadId: String(row.use_id),
              occurredAt: at,
              companyName: leadString(row.organizationName),
              lead: row
            };
            const idempotencyKey = eventId(payload);
            const key = seenEntryKey(idempotencyKey);
            if (seen.has(key)) continue;
            seen.set(key, { key, at });
            events.push({ payload, idempotencyKey });
          }
          nextToken = leadString(batch.metaData.nextToken);
          if (!nextToken) break;
          assertNewPageToken(tokens, nextToken, () =>
            createApiServiceError('LeadBoxer repeated a lead pagination token.')
          );
        }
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
              ctx.warn({ reason: 'leadboxer_lead_events_seen_limit', dropped })
          })
        }
      };
    }
  })
  .build();

export const leadCreated = SlateTrigger.create(spec, {
  key: 'lead_created',
  name: 'New Lead',
  description: 'Fires when a lead is first seen by LeadBoxer.'
})
  .triggerGroup(leadEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['datasetId', 'leadId'])
  .matches(payload => eventSchema.safeParse(payload).data?.kind === 'created')
  .map(async ({ input }) => ({ type: 'lead.created', id: eventId(input), output: input }))
  .build();

export const leadActivity = SlateTrigger.create(spec, {
  key: 'lead_activity',
  name: 'Lead Activity Observed',
  description: 'Fires when a new latest activity timestamp is observed on a LeadBoxer lead.'
})
  .triggerGroup(leadEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['datasetId', 'leadId'])
  .matches(payload => eventSchema.safeParse(payload).data?.kind === 'activity')
  .map(async ({ input }) => ({ type: 'lead.activity', id: eventId(input), output: input }))
  .build();
