import {
  createApiServiceError,
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { LeadfeederClient, type PaginatedResponse } from '../lib/client';
import { spec } from '../spec';

const overlap = 60 * 60 * 1000;
const dayMs = 24 * overlap;
const lateness = 6 * overlap; // Visits can be listed hours after they start.
const pageSize = 100;
const pageBudget = 24;
const maxLeadPage = 100; // Legacy API returns at most 10,000 leads per date range.
const leadSchema = z
  .object({
    leadId: z.string().min(1),
    firstVisitDate: z.iso.date(),
    name: z.string()
  })
  .passthrough();
const visitSchema = z
  .object({
    visitId: z.string().min(1),
    leadId: z.string(),
    startedAt: z.iso.datetime({ offset: true })
  })
  .passthrough();
const eventSchema = z.object({
  accountId: z.string().min(1),
  leadId: z.string(),
  kind: z.enum(['lead', 'visit']),
  lead: leadSchema.optional(),
  visit: visitSchema.optional()
});
const selectionSchema = z.object({
  accountId: z.string().trim().min(1).describe('Leadfeeder account to watch.')
});
const nextPage = z.number().int().positive().nullable();
const scanSchema = z.object({
  from: z.number().int(),
  until: z.number().int(),
  day: z.iso.date(),
  endDay: z.iso.date(),
  baseline: z.boolean(),
  leadsPage: nextPage,
  visitsPage: nextPage
});
const stateSchema = z.object({
  accountId: z.string(),
  startedAt: z.number().int(),
  through: z.number().int(),
  seen: z.array(seenEntrySchema),
  scan: scanSchema.nullish(),
  timezone: z.string().optional()
});
const eventId = (row: z.infer<typeof eventSchema>) =>
  JSON.stringify([row.accountId, row.kind, row.visit?.visitId ?? row.leadId]);
const localDay = (at: number, timeZone: string) => {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(at);
    const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
    return `${values.year}-${values.month}-${values.day}`;
  } catch {
    throw createApiServiceError('Leadfeeder returned an invalid account timezone.');
  }
};

// Visits may omit links. Probe after a full page using the documented page number.
const hasNextPage = (page: PaginatedResponse<unknown>) =>
  Boolean(page.nextPageUrl) || page.items.length >= pageSize;
const nextDay = (day: string) => new Date(Date.parse(day) + dayMs).toISOString().slice(0, 10);

export const websiteActivity = triggerGroup(spec, {
  key: 'website_activity',
  name: 'Website Activity',
  description: 'Watch new visits and newly observed company leads for a Leadfeeder account.',
  selectionSchema,
  eventSchema
})
  .selectionOptions({
    accountId: {
      list: async ctx => {
        if (ctx.input.pageToken != null) {
          throw createApiServiceError('Invalid Leadfeeder account picker page token.');
        }
        const query = ctx.input.query?.trim().toLowerCase();
        const rows = await new LeadfeederClient(ctx.auth.token).getAccounts();
        return {
          options: rows
            .filter(
              row => !query || `${row.name} ${row.accountId}`.toLowerCase().includes(query)
            )
            .map(row => ({
              value: String(row.accountId),
              label: row.name || String(row.accountId)
            })),
          nextPageToken: null
        };
      }
    }
  })
  .routingMatchers(async ctx =>
    (await new LeadfeederClient(ctx.auth.token).getAccounts()).map(row => ({
      accountId: String(row.accountId)
    }))
  )
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { accountId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select an accessible Leadfeeder account.'
      );
      const api = new LeadfeederClient(ctx.auth.token);
      const account = await api.getAccount(accountId);
      if (String(account.accountId) !== accountId || !account.timezone) {
        throw createApiServiceError(
          'Leadfeeder returned an invalid account identity or timezone.'
        );
      }
      const now = Math.floor(Date.now() / 60000) * 60000;
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid Leadfeeder activity checkpoint.'
            );
      const prior =
        saved?.accountId === accountId &&
        (!saved.timezone || saved.timezone === account.timezone)
          ? saved
          : null;
      if (prior && !prior.scan && now <= prior.through) return { events: [] };
      const startedAt = prior?.startedAt ?? now;
      let scan = prior?.scan ? { ...prior.scan } : null;
      if (!scan) {
        const from = prior ? Math.max(startedAt, prior.through - lateness) : now;
        const until = prior ? Math.min(now, prior.through + overlap) : now;
        scan = {
          from,
          until,
          day: localDay(from, account.timezone),
          endDay: localDay(until, account.timezone),
          baseline: !prior,
          leadsPage: 1,
          visitsPage: prior ? 1 : null
        };
      }
      const { from, until, baseline } = scan;
      const seen = new Map(prior?.seen.map(entry => [entry.key, entry]));
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      const add = (payload: z.infer<typeof eventSchema>, at: number) => {
        const idempotencyKey = eventId(payload);
        const key = seenEntryKey(idempotencyKey);
        if (seen.has(key)) return;
        seen.set(key, { key, at });
        if (!baseline) events.push({ payload, idempotencyKey });
      };
      let leadRequests = 0;
      let visitRequests = 0;
      while (scan) {
        const params = { startDate: scan.day, endDate: scan.day, pageSize };
        if (scan.leadsPage !== null && leadRequests < pageBudget) {
          leadRequests++;
          const batch = await api.getLeads(accountId, {
            ...params,
            pageNumber: scan.leadsPage
          });
          for (const result of batch.items) {
            const lead = parseWithServiceError(
              leadSchema,
              result,
              'Leadfeeder returned invalid lead data.'
            );
            if (lead.firstVisitDate !== scan.day) continue;
            add(
              { accountId, kind: 'lead', leadId: lead.leadId, lead },
              Date.parse(lead.firstVisitDate) + 2 * dayMs
            );
          }
          const hasNext = hasNextPage(batch);
          if (hasNext && scan.leadsPage >= maxLeadPage) {
            ctx.warn({
              reason: 'leadfeeder_daily_lead_limit',
              day: scan.day,
              maxLeads: 10000
            });
          }
          scan.leadsPage = hasNext && scan.leadsPage < maxLeadPage ? scan.leadsPage + 1 : null;
        }
        if (scan.visitsPage !== null && visitRequests < pageBudget) {
          visitRequests++;
          const batch = await api.getVisits(accountId, {
            ...params,
            pageNumber: scan.visitsPage
          });
          for (const result of batch.items) {
            const visit = parseWithServiceError(
              visitSchema,
              result,
              'Leadfeeder returned invalid visit data.'
            );
            const at = Date.parse(visit.startedAt);
            if (
              at <= startedAt ||
              at < from ||
              at > until ||
              localDay(at, account.timezone) !== scan.day
            )
              continue;
            add({ accountId, kind: 'visit', leadId: visit.leadId, visit }, at);
          }
          scan.visitsPage = hasNextPage(batch) ? scan.visitsPage + 1 : null;
        }
        if (scan.leadsPage === null && scan.visitsPage === null) {
          scan =
            scan.day === scan.endDay
              ? null
              : {
                  ...scan,
                  day: nextDay(scan.day),
                  leadsPage: 1,
                  visitsPage: baseline ? null : 1
                };
        }
        if (
          scan &&
          (scan.leadsPage === null || leadRequests >= pageBudget) &&
          (scan.visitsPage === null || visitRequests >= pageBudget)
        ) {
          break;
        }
      }
      const through = scan ? (prior?.through ?? startedAt) : until;
      return {
        events,
        updatedState: {
          accountId,
          startedAt,
          through,
          scan,
          timezone: account.timezone,
          seen: pruneSeenEntries(seen.values(), {
            cutoff: through - lateness,
            maxEntries: 10000,
            onOverflow: dropped =>
              ctx.warn({ reason: 'leadfeeder_website_activity_seen_limit', dropped })
          })
        }
      };
    }
  })
  .build();

export const companyLeadDiscovered = SlateTrigger.create(spec, {
  key: 'company_lead_discovered',
  name: 'New Company Lead',
  description: 'Fires when Leadfeeder first reports a company lead for a day being watched.'
})
  .triggerGroup(websiteActivity)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['accountId', 'leadId'])
  .matches(payload => {
    const event = eventSchema.safeParse(payload).data;
    return event?.kind === 'lead' && Boolean(event.lead);
  })
  .map(async ({ input }) => ({
    type: 'company_lead.discovered',
    id: eventId(input),
    output: input
  }))
  .build();

export const websiteVisited = SlateTrigger.create(spec, {
  key: 'website_visited',
  name: 'Website Visit Recorded',
  description: 'Fires when Leadfeeder reports a new website visit.'
})
  .triggerGroup(websiteActivity)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['accountId', 'leadId'])
  .matches(payload => {
    const event = eventSchema.safeParse(payload).data;
    return event?.kind === 'visit' && Boolean(event.visit);
  })
  .map(async ({ input }) => ({ type: 'website.visited', id: eventId(input), output: input }))
  .build();
