import { SlateTrigger, triggerGroup } from '@slates/provider';
import { spec } from '../spec';
import {
  pullRequestEvent,
  pullRequestOutput,
  pushEvent,
  pushOutput,
  repositoryEventSchema
} from './event-schemas';
import { listTargets, register, unregister } from './registration';
import { processWebhook } from './webhook';

export const repositoryEvents = triggerGroup(spec, {
  key: 'repository_events',
  name: 'Repository Events',
  description: 'Watch pushes and pull request activity in Bitbucket repositories.',
  eventSchema: repositoryEventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: listTargets,
      webhookRegister: register,
      webhookUnregister: unregister
    },
    process: processWebhook
  })
  // The runtime routes through the repository target subscription.
  .routingMatchers(async () => [])
  .build();

export const repositoryPush = SlateTrigger.create(spec, {
  key: 'repository_push',
  name: 'Repository Push',
  description: 'Watch pushes that update Git refs in a Bitbucket repository.'
})
  .triggerGroup(repositoryEvents)
  .input(pushEvent)
  .output(pushOutput)
  .eventAttributes(['repositoryId', 'refNames'])
  .matches(payload => pushEvent.safeParse(payload).success)
  .map(async ctx => ({
    type: 'repository.push',
    id: ctx.input.eventId,
    output: ctx.input.output
  }))
  .build();

const pullRequestTrigger = (key: string, name: string, description: string, opened: boolean) =>
  SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(repositoryEvents)
    .input(pullRequestEvent)
    .output(pullRequestOutput)
    .eventAttributes(['repositoryId', 'pullRequestId', 'state'])
    .matches(payload => {
      let parsed = pullRequestEvent.safeParse(payload);
      return parsed.success && (parsed.data.event === 'pullrequest:created') === opened;
    })
    .map(async ctx => ({
      type:
        ctx.input.event === 'pullrequest:created'
          ? 'pull_request.opened'
          : ctx.input.event === 'pullrequest:fulfilled'
            ? 'pull_request.merged'
            : 'pull_request.declined',
      id: ctx.input.eventId,
      output: ctx.input.output
    }))
    .build();

export const pullRequestOpened = pullRequestTrigger(
  'pull_request_opened',
  'Pull Request Opened',
  'Watch new Bitbucket pull requests.',
  true
);
export const pullRequestClosed = pullRequestTrigger(
  'pull_request_closed',
  'Pull Request Closed',
  'Watch Bitbucket pull requests that are merged or declined.',
  false
);
