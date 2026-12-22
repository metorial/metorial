import { SlateTrigger } from 'slates';
import { spec } from '../spec';
import { projectEventSchema, projectEvents } from './project-events-trigger-group';

export { projectEvents };

export const projectTaskTriggers = [
  {
    action: 'added',
    key: 'task_added_to_project',
    name: 'Task Added to Project',
    type: 'task.added_to_project'
  },
  {
    action: 'removed',
    key: 'task_removed_from_project',
    name: 'Task Removed from Project',
    type: 'task.removed_from_project'
  },
  {
    action: 'changed',
    key: 'project_task_changed',
    name: 'Project Task Changed',
    type: 'task.changed'
  }
].map(({ action, key, name, type }) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(projectEvents)
    .authMethods(['pat'])
    .input(projectEventSchema)
    .output(projectEventSchema.omit({ action: true }))
    .eventAttributes(['workspaceId', 'projectId', 'taskId'])
    .matches(payload => {
      let parsed = projectEventSchema.safeParse(payload);
      return (
        parsed.success &&
        parsed.data.action === action &&
        (action !== 'changed' || parsed.data.change !== undefined)
      );
    })
    .map(async ({ input: { action: _action, ...output } }) => ({
      type,
      id: output.eventId,
      output
    }))
    .build()
);
