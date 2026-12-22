import { SlateTrigger } from 'slates';
import { spec } from '../spec';
import { pushEventId, pushEventSchema, pushEvents } from './push-trigger-group';

export { pushEvents };
export const pushReceived = SlateTrigger.create(spec, {
  key: 'push_received',
  name: 'Git Push Received',
  description: 'Watch pushes that update Git refs in the selected Azure Repos repository.'
})
  .triggerGroup(pushEvents)
  .input(pushEventSchema)
  .output(pushEventSchema)
  .eventAttributes(['projectId', 'repositoryId', 'refNames'])
  .matches(payload => pushEventSchema.safeParse(payload).success)
  .map(async ctx => ({
    type: 'git.push',
    id: pushEventId(ctx.input),
    output: ctx.input
  }))
  .build();
