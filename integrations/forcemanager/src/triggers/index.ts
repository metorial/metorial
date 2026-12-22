import { SlateTrigger } from 'slates';
import { spec } from '../spec';
import { accountEvents, changes, eventId, eventSchema } from './accounts-trigger-group';

export { accountEvents };

export const accountTriggers = changes.map(change =>
  SlateTrigger.create(spec, {
    key: `account_${change}`,
    name: change === 'created' ? 'Account Created' : 'Account Updated',
    description:
      change === 'created'
        ? 'Detect an account added to Sage Sales Management.'
        : 'Detect the latest edit to an existing Sage Sales Management account.'
  })
    .triggerGroup(accountEvents)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['accountId'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return event.success && event.data.change === change;
    })
    .map(async ctx => ({
      type: `account.${change}`,
      id: eventId(ctx.input),
      output: ctx.input
    }))
    .build()
);
