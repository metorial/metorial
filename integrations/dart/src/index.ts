import { Slate } from 'slates';
import { spec } from './spec';
import {
  addTaskTimeTracking,
  createComment,
  createDoc,
  createTask,
  deleteDoc,
  deleteTask,
  getCurrentUser,
  getDoc,
  getTask,
  getWorkspaceConfig,
  listComments,
  listDocs,
  listTasks,
  updateDoc,
  updateTask
} from './tools';
import { taskActivity, taskCompleted, taskCreated } from './triggers/task-activity';

export let provider = Slate.create({
  spec,
  tools: [
    createTask,
    updateTask,
    getTask,
    listTasks,
    deleteTask,
    createComment,
    listComments,
    createDoc,
    updateDoc,
    listDocs,
    deleteDoc,
    getWorkspaceConfig,
    getDoc,
    getCurrentUser,
    addTaskTimeTracking
  ],
  triggerGroups: [taskActivity],
  triggers: [taskCreated, taskCompleted]
});
