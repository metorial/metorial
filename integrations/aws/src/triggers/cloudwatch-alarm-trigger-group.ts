import {
  assertNewPageToken,
  createApiServiceError,
  parseWithServiceError,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { AwsClient } from '../lib/client';
import { spec } from '../spec';
import {
  cloudWatchEvent,
  cloudWatchEventId,
  cloudWatchHistoryPage,
  cloudWatchOutput,
  cloudWatchTransition
} from './event-schemas';

const OVERLAP_MS = 15 * 60_000;
const MAX_ADVANCE_MS = 60 * 60_000;
const MAX_LOOKBACK_MS = 29 * 24 * 60 * 60_000; // CloudWatch retains 30 days.
const MAX_PAGES = 25;
const PAGE_SIZE = 100;
const MAX_SEEN = 2 * MAX_PAGES * PAGE_SIZE;

const selectionSchema = z.object({
  alarmName: cloudWatchOutput.shape.alarmName
    .optional()
    .describe(
      'Exact metric alarm name. Leave blank to watch all metric alarms in this region.'
    )
});
const stateSchema = z.object({
  scope: z.string().min(1),
  through: z.number().int().nonnegative(),
  seen: z.array(seenEntrySchema).max(MAX_SEEN)
});

const accountIdFor = async (client: AwsClient) =>
  parseWithServiceError(
    cloudWatchOutput.shape.accountId,
    (await client.getRegionalCallerIdentity()).Account,
    'AWS STS did not return an account ID for the connection.',
    { reason: 'aws_cloudwatch_account_id_invalid' }
  );

const transitionFor = (data?: string) => {
  if (!data) return undefined;
  try {
    return cloudWatchTransition.safeParse(JSON.parse(data)).data;
  } catch {
    return undefined;
  }
};

export const cloudWatchAlarmEvents = triggerGroup(spec, {
  key: 'cloudwatch_alarm_events',
  name: 'CloudWatch Alarm Events',
  description:
    'Watch state transitions for CloudWatch metric alarms in the connected AWS region.',
  eventSchema: cloudWatchEvent,
  selectionSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let client = new AwsClient({ ...ctx.auth, region: ctx.config.region });
      let accountId = await accountIdFor(client);
      let region = client.region;
      let { alarmName } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection ?? {},
        'Choose a valid metric alarm name.',
        { reason: 'aws_cloudwatch_alarm_selection_invalid' }
      );
      let scope = JSON.stringify([accountId, region, alarmName ?? null]);
      let saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved CloudWatch alarm history checkpoint is invalid.',
              { reason: 'aws_cloudwatch_poll_state_invalid' }
            );
      let previous = saved?.scope === scope ? saved : null;
      let now = Date.now();
      if (previous && previous.through > now) return { events: [] };
      let floor = now - MAX_LOOKBACK_MS;
      let checkpoint = Math.max(previous?.through ?? now, floor + OVERLAP_MS);
      if (previous && previous.through < floor + OVERLAP_MS)
        ctx.warn({
          reason: 'aws_cloudwatch_history_expired',
          message:
            'The saved checkpoint is too old for CloudWatch alarm history. Checking the last 29 days.'
        });
      let from = checkpoint - OVERLAP_MS;
      let through = Math.min(now, checkpoint + MAX_ADVANCE_MS);
      let StartDate = new Date(from);
      let EndDate = new Date(through);
      let events: { payload: z.infer<typeof cloudWatchEvent>; idempotencyKey: string }[] = [];
      let seen = new Map((previous?.seen ?? []).map(({ key, at }) => [key, at]));
      let tokens = new Set<string>();
      let NextToken: string | undefined;
      let missingState = 0;
      let latest = 0;
      let commit = (upTo: number) => {
        let recent = [...seen]
          .filter(([, at]) => at >= upTo - OVERLAP_MS)
          .map(([key, at]) => ({ key, at }));
        if (recent.length > MAX_SEEN)
          throw createApiServiceError(
            'Too many recent CloudWatch transitions. Select one metric alarm.',
            { reason: 'aws_cloudwatch_seen_limit' }
          );
        if (missingState)
          ctx.warn({
            reason: 'aws_cloudwatch_history_state_missing',
            message: `CloudWatch did not provide recognizable state details for ${missingState} transitions.`
          });
        return { events, updatedState: { scope, through: upTo, seen: recent } };
      };
      for (let page = 0; page < MAX_PAGES; page++) {
        let response = await client.describeAlarmHistory({
          AlarmName: alarmName,
          AlarmTypes: ['MetricAlarm'],
          HistoryItemType: 'StateUpdate',
          MaxRecords: PAGE_SIZE,
          ScanBy: 'TimestampAscending',
          StartDate,
          EndDate,
          NextToken
        });
        let history = parseWithServiceError(
          cloudWatchHistoryPage,
          response,
          'CloudWatch returned an invalid alarm history page.',
          { reason: 'aws_cloudwatch_history_page_invalid' }
        );
        for (let item of history.AlarmHistoryItems ?? []) {
          if (alarmName !== undefined && item.AlarmName !== alarmName)
            throw createApiServiceError('CloudWatch returned history for another alarm.', {
              reason: 'aws_cloudwatch_history_alarm_mismatch'
            });
          let timestamp = item.Timestamp.getTime();
          if (timestamp < from || timestamp > through) continue;
          latest = Math.max(latest, timestamp);
          let transition = transitionFor(item.HistoryData);
          let payload = {
            type: 'alarm.state_changed',
            accountId,
            region,
            alarmName: item.AlarmName,
            previousState: transition?.oldState?.stateValue,
            state: transition?.newState.stateValue,
            reason: transition?.newState.stateReason,
            summary: item.HistorySummary,
            occurredAt: item.Timestamp.toISOString()
          } as const;
          let idempotencyKey = cloudWatchEventId(payload);
          if (seen.has(idempotencyKey)) continue;
          seen.set(idempotencyKey, timestamp);
          if (!transition) missingState++;
          if (previous) events.push({ payload, idempotencyKey });
        }
        NextToken = history.NextToken;
        if (!NextToken) return commit(through);
        assertNewPageToken(tokens, NextToken, () =>
          createApiServiceError('CloudWatch repeated an alarm history page token.', {
            reason: 'aws_cloudwatch_history_page_token_repeated'
          })
        );
      }
      // History is ascending, so a busy window can resume at the last transition read.
      if (latest > checkpoint) return commit(latest);
      throw createApiServiceError(
        `CloudWatch alarm history exceeded ${MAX_PAGES} pages. Select one metric alarm to narrow the watch.`,
        {
          reason: 'aws_cloudwatch_history_page_limit'
        }
      );
    }
  })
  .routingMatchers(async ctx => [
    {
      accountId: await accountIdFor(new AwsClient({ ...ctx.auth, region: ctx.config.region })),
      region: ctx.config.region
    }
  ])
  .build();
