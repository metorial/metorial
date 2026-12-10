import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  clearCompletedTasks,
  createTask,
  createTaskList,
  deleteTask,
  deleteTaskList,
  getTask,
  listTaskLists,
  listTasks,
  moveTask,
  updateTask,
  updateTaskList
} from './tools';
import { taskCompleted, taskCompletionEvents } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    listTaskLists,
    createTaskList,
    updateTaskList,
    deleteTaskList,
    listTasks,
    getTask,
    createTask,
    updateTask,
    deleteTask,
    moveTask,
    clearCompletedTasks
  ],
  triggerGroups: [taskCompletionEvents],
  triggers: [taskCompleted],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://tasks.googleapis.com/tasks/v1/users/@me/lists',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'google',
        url: 'https://www.google.com/appsstatus/dashboard/incidents.json',
        products: ['Google Tasks']
      }
    })
  }
});
