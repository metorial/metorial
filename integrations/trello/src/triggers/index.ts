import { SlateTrigger } from 'slates';
import { spec } from '../spec';
import {
  boardActionKey,
  boardActionSchema,
  boardActions
} from './board-actions-trigger-group';

export { boardActions };

export const boardActionTriggers = [
  {
    events: ['createCard', 'copyCard'],
    key: 'card_created',
    name: 'Card Created',
    type: 'card.created'
  },
  { events: ['updateCard'], key: 'card_updated', name: 'Card Updated', type: 'card.updated' },
  {
    events: ['commentCard'],
    key: 'card_comment_posted',
    name: 'Card Comment Posted',
    type: 'card.comment_posted'
  }
].map(({ events, key, name, type }) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(boardActions)
    .input(boardActionSchema)
    .output(boardActionSchema)
    .eventAttributes(['boardId', 'cardId', 'actorId'])
    .matches(payload => {
      let parsed = boardActionSchema.safeParse(payload);
      return parsed.success && events.includes(parsed.data.event);
    })
    .map(async ctx => ({ type, id: boardActionKey(ctx.input), output: ctx.input }))
    .build()
);
