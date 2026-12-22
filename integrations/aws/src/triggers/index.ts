import { SlateTrigger } from 'slates';
import { spec } from '../spec';
import { cloudWatchAlarmEvents } from './cloudwatch-alarm-trigger-group';
import { cloudWatchEvent, cloudWatchEventId, cloudWatchOutput } from './event-schemas';

export { cloudWatchAlarmEvents };

export const cloudWatchAlarmStateChanged = SlateTrigger.create(spec, {
  key: 'cloudwatch_alarm_state_changed',
  name: 'CloudWatch Alarm State Changed',
  description: 'A CloudWatch metric alarm switched between OK, ALARM, and INSUFFICIENT_DATA.'
})
  .triggerGroup(cloudWatchAlarmEvents)
  .input(cloudWatchEvent)
  .output(cloudWatchOutput)
  .eventAttributes(['accountId', 'region', 'alarmName', 'state'])
  .matches(payload => cloudWatchEvent.safeParse(payload).success)
  .map(async ({ input: { type, ...output } }) => ({
    type,
    id: cloudWatchEventId({ type, ...output }),
    output
  }))
  .build();
