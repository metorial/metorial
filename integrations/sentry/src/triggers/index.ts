import { SlateTrigger, triggerGroup } from 'slates';
import { spec } from '../spec';
import { eventId, eventSchema, outputSchema } from './event-schemas';
import { autoRegistration } from './registration';
import { processServiceHook } from './webhook';

export const projectServiceHookEvents = triggerGroup(spec, {
  key: 'project_service_hook_events',
  name: 'Project Service Hook Events',
  description: 'Receives new Sentry events from projects where service hooks are enabled.',
  eventSchema
})
  .webhook({ autoRegistration, process: processServiceHook })
  // Automatic project subscriptions route events to connections.
  .routingMatchers(async () => [])
  .build();

export const eventCreated = SlateTrigger.create(spec, {
  key: 'event_created',
  name: 'Event Created',
  description:
    'Fires when Sentry processes a new event in a project with service hooks enabled.'
})
  .triggerGroup(projectServiceHookEvents)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['organizationId', 'projectId', 'issueId', 'eventId', 'platform'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ctx => {
    const { type, region: _, ...output } = ctx.input;
    return { type, id: eventId(ctx.input), output };
  })
  .build();
