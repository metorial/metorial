import { SlateTrigger } from 'slates';
import { spec } from '../spec';
import { activityKey, activitySchema, boardActivity } from './board-activity-trigger-group';

export { boardActivity };

export const activityTriggers = [
  {
    event: 'create_pulse',
    key: 'board_item_created',
    name: 'Board Item Created',
    type: 'item.created'
  },
  {
    event: 'update_column_value',
    key: 'board_column_value_changed',
    name: 'Board Column Value Changed',
    type: 'item.column_value_changed'
  }
].map(({ event, key, name, type }) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(boardActivity)
    .input(activitySchema)
    .output(activitySchema)
    .eventAttributes(['boardId', 'accountId', 'userId'])
    .matches(payload => {
      let parsed = activitySchema.safeParse(payload);
      return parsed.success && parsed.data.event === event;
    })
    .map(async ctx => ({ type, id: activityKey(ctx.input), output: ctx.input }))
    .build()
);
