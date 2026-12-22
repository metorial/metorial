import { seenEntryKey } from 'slates';
import { z } from 'zod';

const alarmState = z.enum(['OK', 'ALARM', 'INSUFFICIENT_DATA']);
export const cloudWatchOutput = z.object({
  accountId: z.string().regex(/^\d{12}$/),
  region: z.string().min(1),
  alarmName: z.string().min(1).max(255),
  previousState: alarmState.optional(),
  state: alarmState.optional(),
  reason: z.string().optional(),
  summary: z.string().optional(),
  occurredAt: z.iso.datetime()
});

export const cloudWatchEvent = cloudWatchOutput.extend({
  type: z.literal('alarm.state_changed')
});

export const cloudWatchTransition = z.object({
  oldState: z.object({ stateValue: alarmState }).optional(),
  newState: z.object({ stateValue: alarmState, stateReason: z.string().optional() })
});

export const cloudWatchHistoryPage = z.object({
  NextToken: z.string().min(1).optional(),
  AlarmHistoryItems: z
    .array(
      z.object({
        AlarmName: cloudWatchOutput.shape.alarmName,
        Timestamp: z.date(),
        HistoryItemType: z.literal('StateUpdate'),
        HistorySummary: z.string().optional(),
        HistoryData: z.string().optional()
      })
    )
    .max(100)
    .optional()
});

export const cloudWatchEventId = (event: z.infer<typeof cloudWatchEvent>) =>
  `alarm:${seenEntryKey(JSON.stringify([event.accountId, event.region, event.alarmName, event.occurredAt]))}`;
