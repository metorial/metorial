import { SlateTrigger } from 'slates';
import { spec } from '../spec';
import { activityLogEvents } from './activity-log-trigger-group';
import { type LifecycleEvent, lifecycleEventId, lifecycleEventSchema } from './event-schemas';

let activityTrigger = (action: LifecycleEvent['action'], label: string) =>
  SlateTrigger.create(spec, {
    key: `function_app_${action}`,
    name: `Function App ${label}`,
    description: `An Azure management action successfully ${action} a function app.`
  })
    .triggerGroup(activityLogEvents)
    .input(lifecycleEventSchema)
    .output(lifecycleEventSchema)
    .eventAttributes(['resourceId', 'action'])
    .matches(payload => {
      let parsed = lifecycleEventSchema.safeParse(payload);
      return parsed.success && parsed.data.action === action;
    })
    .map(async ctx => ({
      type: `function_app.${action}`,
      id: lifecycleEventId(ctx.input),
      output: ctx.input
    }))
    .build();

export let triggerGroups = [activityLogEvents];
export let triggers = [
  activityTrigger('started', 'Started'),
  activityTrigger('stopped', 'Stopped'),
  activityTrigger('restarted', 'Restarted')
];
