import { SlateTrigger } from 'slates';
import { spec } from '../spec';
import { taskEventSchema, taskEvents } from './task-events-trigger-group';

export { taskEvents };

export const taskTriggers = [
  { event: 'taskCreated', key: 'task_created', name: 'Task Created', type: 'task.created' },
  {
    event: 'taskStatusUpdated',
    key: 'task_status_updated',
    name: 'Task Status Updated',
    type: 'task.status_updated'
  },
  { event: 'taskDeleted', key: 'task_deleted', name: 'Task Deleted', type: 'task.deleted' }
].map(({ event, key, name, type }) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(taskEvents)
    .input(taskEventSchema)
    .output(taskEventSchema.omit({ event: true }))
    .eventAttributes(['workspaceId', 'taskId', 'listId'])
    .matches(payload => {
      let parsed = taskEventSchema.safeParse(payload);
      return parsed.success && parsed.data.event === event;
    })
    .map(async ({ input: { event: _event, ...output } }) => ({
      type,
      id: output.eventId,
      output
    }))
    .build()
);
