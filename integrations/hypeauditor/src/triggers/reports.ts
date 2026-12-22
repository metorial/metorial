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
import { Client } from '../lib/client';
import { spec } from '../spec';

const pageSize = 100;
const maxPages = 20;
const hour = 3600;
const day = 24 * hour;
const maxSeen = 6000;
const seconds = z.number().int().min(0).max(253_402_300_799);
const id = z.union([z.string().min(1), z.number().int().nonnegative()]).transform(String);
const timestamp = z.iso.datetime({ offset: true });

const activityPage = z.object({
  result: z.object({
    data: z
      .array(
        z.object({
          id,
          type: z.string().min(1),
          username: z.string().nullish(),
          time_add: seconds,
          time_pay: seconds,
          completed: z.union([z.literal(0), z.literal(1)]),
          time_completed: seconds.nullish(),
          refunded: z.boolean().optional()
        })
      )
      .max(pageSize)
  })
});
const networkPage = z.object({
  result: z.object({
    creators: z
      .array(
        z.object({
          id,
          accounts: z.array(
            z.object({
              id,
              social_network: z.string().min(1),
              title: z.string().nullish(),
              username: z.string().nullish(),
              is_report_unlocked: z.boolean(),
              report_unlock_date: timestamp.nullish()
            })
          )
        })
      )
      .max(pageSize),
    next_cursor: z.union([z.string().min(1), z.number().int().nonnegative()]).nullish()
  })
});

const outputSchema = z.object({
  accountId: z.string().min(1),
  platform: z.string().min(1),
  occurredAt: timestamp,
  username: z.string().nullish(),
  title: z.string().nullish(),
  creatorId: z.string().optional(),
  reportRequestedAt: timestamp.optional(),
  reportUnlockedAt: timestamp.optional(),
  reportCompletedAt: timestamp.optional(),
  refunded: z.boolean().optional()
});
const eventSchema = outputSchema.extend({
  id: z.string().min(1),
  kind: z.enum(['report_unlocked', 'report_completed', 'my_network_report_unlocked'])
});
type ReportEvent = z.infer<typeof eventSchema>;
type Track = (payload: ReportEvent) => void;
const stateSchema = z
  .object({
    clientId: z.string().min(1),
    startedAt: seconds,
    through: seconds,
    seen: z.array(seenEntrySchema).max(maxSeen)
  })
  .refine(value => value.startedAt <= value.through);

const iso = (value: number) => new Date(value * 1000).toISOString();
const accountDate = (value: number) => iso(value).slice(0, 19).replace('T', ' ');
const networkDate = (value: number) => iso(value).replace('.000Z', '+00:00');
const pagingError = () =>
  createApiServiceError('The HypeAuditor event window could not be fully paged.');

const readActivity = async (client: Client, from: number, to: number, track: Track) => {
  // This endpoint filters by payment time, not completion time.
  const paidFrom = Math.max(0, from - day);
  for (let page = 0; page < maxPages; page++) {
    const response = parseWithServiceError(
      activityPage,
      await client.getUnlockedReports({
        dateFrom: accountDate(paidFrom),
        dateTo: accountDate(to),
        offset: page * pageSize,
        limit: pageSize
      }),
      'HypeAuditor returned an invalid unlocked reports page.'
    );
    for (const row of response.result.data) {
      if (row.time_pay < paidFrom || row.time_pay > to) continue;
      const common = {
        accountId: row.id,
        platform: row.type,
        username: row.username,
        reportRequestedAt: iso(row.time_add),
        reportUnlockedAt: iso(row.time_pay),
        refunded: row.refunded
      };
      const attempt = [row.type, row.id, row.time_add, row.time_pay];
      track({
        ...common,
        kind: 'report_unlocked',
        id: JSON.stringify(['report_unlocked', ...attempt]),
        occurredAt: common.reportUnlockedAt
      });
      if (row.completed === 1 && row.time_completed) {
        const reportCompletedAt = iso(row.time_completed);
        track({
          ...common,
          kind: 'report_completed',
          id: JSON.stringify(['report_completed', ...attempt]),
          // Cached reports can carry a completion time older than the unlock itself.
          occurredAt: iso(Math.max(row.time_completed, row.time_pay)),
          reportCompletedAt
        });
      }
    }
    if (response.result.data.length < pageSize) return;
  }
  throw pagingError();
};

const readNetwork = async (client: Client, from: number, to: number, track: Track) => {
  let cursor: string | number | undefined;
  const seen = new Set<string>();
  for (let page = 0; page < maxPages; page++) {
    const response = parseWithServiceError(
      networkPage,
      await client.getCreators({
        reportUnlockedFrom: networkDate(from),
        reportUnlockedTo: networkDate(to),
        cursor,
        limit: pageSize
      }),
      'HypeAuditor returned an invalid My Network page.'
    );
    for (const creator of response.result.creators) {
      for (const account of creator.accounts) {
        if (!account.is_report_unlocked || !account.report_unlock_date) continue;
        const reportUnlockedAt = new Date(account.report_unlock_date).toISOString();
        track({
          kind: 'my_network_report_unlocked',
          id: JSON.stringify([
            'my_network_report_unlocked',
            account.social_network,
            account.id,
            reportUnlockedAt
          ]),
          accountId: account.id,
          creatorId: creator.id,
          platform: account.social_network,
          username: account.username,
          title: account.title,
          occurredAt: reportUnlockedAt,
          reportUnlockedAt
        });
      }
    }
    cursor = response.result.next_cursor ?? undefined;
    if (cursor === undefined) return;
    assertNewPageToken(seen, String(cursor), pagingError);
  }
  throw pagingError();
};

const reportGroup = (
  key: string,
  name: string,
  read: (client: Client, from: number, to: number, track: Track) => Promise<void>
) =>
  triggerGroup(spec, { key, name, eventSchema })
    .polling({
      intervalSeconds: 900,
      pollEvents: async ctx => {
        const now = Math.floor(Date.now() / 1000);
        const clientId = ctx.auth.clientId;
        if (ctx.input.state == null) {
          return {
            events: [],
            updatedState: { clientId, startedAt: now, through: now, seen: [] }
          };
        }
        const state = parseWithServiceError(
          stateSchema,
          ctx.input.state,
          'The saved HypeAuditor report checkpoint is invalid.'
        );
        if (state.clientId !== clientId) {
          throw createApiServiceError(
            'The report checkpoint belongs to a different HypeAuditor account.'
          );
        }
        const from = Math.max(state.startedAt, state.through - hour);
        const to = Math.min(now - 60, state.through + day);
        if (to <= state.through) return { events: [] };
        const events: { payload: ReportEvent; idempotencyKey: string }[] = [];
        const seen = new Map(state.seen.map(entry => [entry.key, entry]));
        await read(new Client({ ...ctx.auth, apiVersion: '2' }), from, to, payload => {
          const at = Date.parse(payload.occurredAt) / 1000;
          if (at <= state.startedAt || at < from || at > to) return;
          const key = seenEntryKey(payload.id);
          if (seen.has(key)) return;
          seen.set(key, { key, at });
          events.push({ payload, idempotencyKey: payload.id });
        });
        const retained = pruneSeenEntries(seen.values(), {
          cutoff: to - hour,
          maxEntries: maxSeen,
          onOverflow: () => {
            throw pagingError();
          }
        });
        return {
          events: events.sort((a, b) =>
            a.payload.occurredAt.localeCompare(b.payload.occurredAt)
          ),
          updatedState: { ...state, through: to, seen: retained }
        };
      }
    })
    .routingMatchers(async ctx => [{ clientId: ctx.auth.clientId }])
    .build();

export const reportActivity = reportGroup('report_activity', 'Report Activity', readActivity);
export const myNetworkReports = reportGroup(
  'my_network_reports',
  'My Network Reports',
  readNetwork
);

export const reportTriggers = (
  [
    ['report_unlocked', 'Report Unlocked', 'report.unlocked', reportActivity],
    ['report_completed', 'Report Completed', 'report.completed', reportActivity],
    [
      'my_network_report_unlocked',
      'My Network Report Unlocked',
      'my_network.report_unlocked',
      myNetworkReports
    ]
  ] as const
).map(([key, name, type, group]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(group)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['accountId', 'platform', 'creatorId'])
    .matches(payload => {
      const result = eventSchema.safeParse(payload);
      return result.success && result.data.kind === key;
    })
    .map(async ({ input: { id, kind: _kind, ...output } }) => ({ type, id, output }))
    .build()
);
