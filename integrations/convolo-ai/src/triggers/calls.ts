import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { DialerClient } from '../lib/dialer-client';
import { SpeedToLeadClient } from '../lib/speed-to-lead-client';
import { spec } from '../spec';

const pageSize = 500;
const pageLimit = 5;
const overlap = 60 * 60 * 1000;
const horizon = 48 * overlap;
const maxSeen = pageLimit * pageSize;
const scanSchema = z
  .object({
    start: z.number().int().nonnegative(),
    until: z.number().int().nonnegative(),
    nextPage: z.number().int().positive(),
    rawRead: z.number().int().nonnegative(),
    widgetId: z.number().int().positive().nullable()
  })
  .refine(scan => scan.start <= scan.until);
const savedSchema = z.object({
  binding: z.string(),
  through: z.number().int().nonnegative(),
  seen: z.array(seenEntrySchema).max(maxSeen),
  scan: scanSchema.optional()
});
const time = z.iso.datetime({ offset: true });
// The dialer report is requested in UTC; its timestamp format is undocumented.
const dialerTime = z.iso.datetime({ offset: true, local: true });
const utc = (value: string) => (/(Z|[+-]\d{2}:?\d{2})$/.test(value) ? value : `${value}Z`);
const opaqueId = z.string().min(1).max(128);
const reportLead = z.object({ lead_id: opaqueId, time_created_iso_string: time });
const speedReport = z.object({
  success: z.literal(true),
  data: z.object({
    page: z.number().int().positive(),
    calls_total: z.number().int().nonnegative()
  }),
  endCallPayloadList: z
    .array(
      z.discriminatedUnion('type', [
        z.object({
          type: z.literal('end_call'),
          call_id: opaqueId,
          widget_key: opaqueId,
          call_status: z.string().min(1),
          // Documented as nullable: https://app.brightcall.ai/brightcall-external-api/
          time_ended_iso_string: time.nullish(),
          total_duration_sec: z.number().nonnegative().nullish()
        }),
        z.object({
          type: z.literal('lead_created'),
          widget_key: opaqueId.nullish(),
          lead: z.unknown().optional()
        })
      ])
    )
    .max(pageSize)
});
const dialerReport = z.object({
  success: z.literal(true),
  page: z.number().int().positive(),
  pagesCount: z.number().int().nonnegative(),
  calls: z
    .array(
      z.object({
        id: z.union([opaqueId, z.number().int().nonnegative()]),
        uniqueId: opaqueId,
        timestamp: dialerTime,
        type: z.number().int(),
        state: z.number().int(),
        projectId: z.union([opaqueId, z.number().int().nonnegative()]).nullish(),
        totalTime: z.number().nonnegative().nullish()
      })
    )
    .max(pageSize)
});
const speedEvent = z.object({
  callId: opaqueId,
  widgetKey: opaqueId,
  status: z.string().min(1),
  endedAt: time,
  durationSeconds: z.number().nonnegative().nullish()
});
const leadEvent = z.object({ leadId: opaqueId, widgetKey: opaqueId, createdAt: time });
const speedSourceEvent = z.union([speedEvent, leadEvent]);
const dialerEvent = z.object({
  callId: opaqueId,
  sessionId: opaqueId,
  timestamp: z.string(),
  callType: z.number().int(),
  state: z.number().int(),
  projectId: opaqueId.optional(),
  durationSeconds: z.number().nonnegative().nullish()
});

const identity = (family: string, token: string, widget?: string) =>
  createHash('sha256')
    .update(JSON.stringify(['convolo-call-reports', family, token, widget]))
    .digest('hex');
const date = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const readWindow = (state: unknown, binding: string) => {
  const now = Date.now();
  const saved: z.infer<typeof savedSchema> =
    state == null
      ? { binding, through: Math.max(0, now - overlap), seen: [] }
      : parseWithServiceError(
          savedSchema,
          state,
          'Invalid Brightcall call report checkpoint.'
        );
  if (saved.binding !== binding)
    throw createApiServiceError(
      'The Brightcall call report checkpoint belongs to a different connection.'
    );
  return { now, saved };
};
type Scan = z.infer<typeof scanSchema>;
const collect = async <T>(args: {
  state: unknown;
  binding: string;
  warn: (code: string) => void;
  readPage: (
    scan: Scan,
    from: string,
    to: string
  ) => Promise<{
    items: T[];
    more: boolean;
    count: number;
  }>;
  resolveWidgetId?: () => Promise<number | null>;
  identify: (item: T) => { occurredAt: string; idempotencyKey: string };
}) => {
  const { now, saved } = readWindow(args.state, args.binding);
  const scan = saved.scan ?? {
    start: Math.max(
      0,
      now - horizon,
      Math.min(now, saved.through) - (args.state == null ? 0 : overlap)
    ),
    until: now,
    nextPage: 1,
    rawRead: 0,
    widgetId: (await args.resolveWidgetId?.()) ?? null
  };
  // Keep the UTC query and its event-time cutoff fixed while resuming pages.
  // Include the previous day for calls that began before midnight.
  const { start, until } = scan;
  const fromDate = date(Math.max(0, start - 24 * overlap));
  const toDate = date(until);
  const seen = new Map(
    pruneSeenEntries(saved.seen, { cutoff: start, maxEntries: maxSeen }).map(entry => [
      entry.key,
      entry
    ])
  );
  const events: { payload: T; idempotencyKey: string }[] = [];
  let cursor = scan;
  const remembered = (cutoff: number) =>
    pruneSeenEntries(seen.values(), {
      cutoff,
      maxEntries: maxSeen,
      onOverflow: () => args.warn('convolo_poll_dedup_limit')
    });
  for (let request = 0; request < pageLimit; request++) {
    const result = await args.readPage(cursor, fromDate, toDate);
    for (const payload of result.items) {
      const { occurredAt, idempotencyKey } = args.identify(payload);
      const at = Date.parse(occurredAt);
      if (at < start || at > until) continue;
      const key = seenEntryKey(idempotencyKey);
      if (seen.has(key)) continue;
      seen.set(key, { key, at });
      events.push({ payload, idempotencyKey });
    }
    if (!result.more)
      return {
        events,
        updatedState: {
          binding: args.binding,
          through: until,
          seen: remembered(until - overlap)
        }
      };
    cursor = {
      ...cursor,
      nextPage: cursor.nextPage + 1,
      rawRead: cursor.rawRead + result.count
    };
  }
  return {
    events,
    updatedState: {
      binding: args.binding,
      through: saved.through,
      seen: remembered(start),
      scan: cursor
    }
  };
};

const speedType = 'speed_to_lead.call_completed';
const leadType = 'speed_to_lead.lead_created';
const dialerType = 'dialer.call_reported';
export const speedToLeadCalls = triggerGroup(spec, {
  key: 'speed_to_lead_calls',
  name: 'Speed To Lead Calls',
  description: 'Checks call completions and newly reported leads for the connected widget.',
  eventSchema: speedSourceEvent
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { token, widgetKey, speedToLeadReportsToken } = ctx.auth;
      if (!speedToLeadReportsToken) return { events: [] };
      const client = new SpeedToLeadClient({ apiKey: token, widgetKey });
      return collect<z.infer<typeof speedSourceEvent>>({
        state: ctx.input.state,
        binding: `leads:${widgetKey ?? ''}`,
        warn: code => ctx.warn(code),
        resolveWidgetId: async () => {
          try {
            return await client.getReportWidgetId(speedToLeadReportsToken);
          } catch (error) {
            // Widget discovery has a separate scope. The report still checks
            // the account credential and every row is scoped by widget key.
            const status = getUpstreamErrorStatus(error);
            if (status !== 401 && status !== 403) throw error;
            return null;
          }
        },
        readPage: async ({ nextPage: page, rawRead, widgetId }, dateFrom, dateTo) => {
          const response = parseWithServiceError(
            speedReport,
            await client.getCallReports(
              {
                page,
                dateFrom,
                dateTo,
                maxCalls: pageSize,
                ...(widgetId === null ? {} : { widgetIds: String(widgetId) })
              },
              speedToLeadReportsToken
            ),
            'Invalid Brightcall Speed To Lead report.'
          );
          if (response.data.page !== page)
            throw createApiServiceError(
              'Brightcall returned inconsistent Speed To Lead report pagination.'
            );
          const count = response.endCallPayloadList.length;
          return {
            items: response.endCallPayloadList.flatMap<z.infer<typeof speedSourceEvent>>(
              row => {
                if (row.widget_key !== widgetKey) return [];
                if (row.type === 'end_call') {
                  if (!row.time_ended_iso_string) {
                    ctx.warn('convolo_poll_call_without_end_time');
                    return [];
                  }
                  return [
                    {
                      callId: row.call_id,
                      widgetKey,
                      status: row.call_status,
                      endedAt: row.time_ended_iso_string,
                      durationSeconds: row.total_duration_sec
                    }
                  ];
                }
                const lead = reportLead.safeParse(row.lead);
                return lead.success
                  ? [
                      {
                        leadId: lead.data.lead_id,
                        widgetKey,
                        createdAt: lead.data.time_created_iso_string
                      }
                    ]
                  : [];
              }
            ),
            count,
            // Lead rows share the page with calls, so a full page may have a successor.
            more:
              count === pageSize || (count > 0 && rawRead + count < response.data.calls_total)
          };
        },
        identify: item =>
          'leadId' in item
            ? { occurredAt: item.createdAt, idempotencyKey: `${leadType}:${item.leadId}` }
            : { occurredAt: item.endedAt, idempotencyKey: `${speedType}:${item.callId}` }
      });
    }
  })
  .routingMatchers(async ctx =>
    ctx.auth.speedToLeadReportsToken
      ? [{ binding: identity('leads', ctx.auth.speedToLeadReportsToken, ctx.auth.widgetKey) }]
      : []
  )
  .build();

export const dialerCalls = triggerGroup(spec, {
  key: 'dialer_calls',
  name: 'Power Dialer Calls',
  description: 'Checks the Power Dialer report for newly reported calls.',
  eventSchema: dialerEvent
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const key = ctx.auth.dialerToken;
      if (!key) return { events: [] };
      const client = new DialerClient({ apiKey: key });
      return collect({
        state: ctx.input.state,
        binding: 'dialer',
        warn: code => ctx.warn(code),
        readPage: async ({ nextPage: page }, dayFrom, dayTo) => {
          const response = parseWithServiceError(
            dialerReport,
            await client.getCallsList({
              page,
              dayFrom,
              dayTo,
              timezone: 'UTC',
              dateInterval: 'day',
              itemsPerPage: pageSize,
              sortBy: 'timestamp',
              sortDirection: 'ASC'
            }),
            'Invalid Brightcall Power Dialer report.'
          );
          if (
            response.page !== page ||
            (page < response.pagesCount && response.calls.length === 0)
          ) {
            throw createApiServiceError(
              'Brightcall returned inconsistent Power Dialer report pagination.'
            );
          }
          return {
            items: response.calls.map(row => ({
              callId: String(row.id),
              sessionId: row.uniqueId,
              callType: row.type,
              state: row.state,
              timestamp: row.timestamp,
              durationSeconds: row.totalTime,
              projectId: row.projectId == null ? undefined : String(row.projectId)
            })),
            count: response.calls.length,
            more: page < response.pagesCount
          };
        },
        identify: item => ({
          occurredAt: utc(item.timestamp),
          idempotencyKey: `${dialerType}:${item.callId}`
        })
      });
    }
  })
  .routingMatchers(async ctx =>
    ctx.auth.dialerToken ? [{ binding: identity('dialer', ctx.auth.dialerToken) }] : []
  )
  .build();

export const speedToLeadLeadCreated = SlateTrigger.create(spec, {
  key: 'speed_to_lead_lead_created',
  name: 'Speed To Lead Lead Created'
})
  .triggerGroup(speedToLeadCalls)
  .input(leadEvent)
  .output(leadEvent)
  .eventAttributes(['leadId', 'widgetKey'])
  .matches(value => leadEvent.safeParse(value).success)
  .map(async ({ input }) => ({
    type: leadType,
    id: `${leadType}:${input.leadId}`,
    output: input
  }))
  .build();

export const speedToLeadCallCompleted = SlateTrigger.create(spec, {
  key: 'speed_to_lead_call_completed',
  name: 'Speed To Lead Call Completed'
})
  .triggerGroup(speedToLeadCalls)
  .input(speedEvent)
  .output(speedEvent)
  .eventAttributes(['callId', 'widgetKey', 'status'])
  .matches(value => speedEvent.safeParse(value).success)
  .map(async ({ input }) => ({
    type: speedType,
    id: `${speedType}:${input.callId}`,
    output: input
  }))
  .build();

export const dialerCallReported = SlateTrigger.create(spec, {
  key: 'dialer_call_reported',
  name: 'Power Dialer Call Reported'
})
  .triggerGroup(dialerCalls)
  .input(dialerEvent)
  .output(dialerEvent)
  .eventAttributes(['callId', 'sessionId', 'projectId', 'state'])
  .matches(value => dialerEvent.safeParse(value).success)
  .map(async ({ input }) => ({
    type: dialerType,
    id: `${dialerType}:${input.callId}`,
    output: input
  }))
  .build();
