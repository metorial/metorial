import { Slate } from 'slates';
import { spec } from './spec';
import {
  createComment,
  createCustomField,
  createProject,
  createRecurringTask,
  createTask,
  deleteCustomField,
  deleteRecurringTask,
  deleteTask,
  getCurrentUser,
  getProject,
  getTask,
  listComments,
  listCustomFields,
  listProjects,
  listRecurringTasks,
  listSchedules,
  listStatuses,
  listTasks,
  listUsers,
  listWorkspaces,
  setCustomFieldValue,
  updateTask
} from './tools';
import { taskEvents, taskTriggers } from './triggers/task-events';
export let provider = Slate.create({
  spec,
  tools: [
    createTask,
    getTask,
    listTasks,
    updateTask,
    deleteTask,
    createProject,
    getProject,
    listProjects,
    createRecurringTask,
    listRecurringTasks,
    deleteRecurringTask,
    listComments,
    createComment,
    listCustomFields,
    createCustomField,
    deleteCustomField,
    setCustomFieldValue,
    listWorkspaces,
    listStatuses,
    listSchedules,
    listUsers,
    getCurrentUser
  ],
  triggerGroups: [taskEvents],
  triggers: taskTriggers
});
