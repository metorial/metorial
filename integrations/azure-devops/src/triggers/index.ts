import { SlateTrigger } from 'slates';
import { spec } from '../spec';
import {
  workItemEventId,
  workItemEventSchema,
  workItemEvents
} from './work-items-trigger-group';

const workItemTrigger = (
  key: string,
  name: string,
  description: string,
  type: string,
  isCreation: boolean
) =>
  SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(workItemEvents)
    .input(workItemEventSchema)
    .output(workItemEventSchema)
    .eventAttributes(['workItemId', 'project', 'workItemType', 'state'])
    .matches(payload => {
      let event = workItemEventSchema.safeParse(payload);
      return event.success && (event.data.revision === 1) === isCreation;
    })
    .map(async ctx => ({ type, id: workItemEventId(ctx.input), output: ctx.input }))
    .build();

export { workItemEvents };
export const workItemCreated = workItemTrigger(
  'work_item_created',
  'Work Item Created',
  'Watch for the first revision of an Azure Boards work item.',
  'work_item.created',
  true
);
export const workItemUpdated = workItemTrigger(
  'work_item_updated',
  'Work Item Updated',
  'Watch for later revisions of an Azure Boards work item.',
  'work_item.updated',
  false
);
