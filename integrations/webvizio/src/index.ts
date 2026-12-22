import { Slate } from 'slates';
import { spec } from './spec';
import {
  createComment,
  createProject,
  createTask,
  deleteComment,
  deleteProject,
  deleteTask,
  findComment,
  findProject,
  findTask,
  updateProject,
  updateTask
} from './tools';
import { feedbackEvents, newComment, newTask } from './triggers/feedback';
export let provider = Slate.create({
  spec,
  tools: [
    createProject,
    findProject,
    updateProject,
    deleteProject,
    createTask,
    findTask,
    updateTask,
    deleteTask,
    createComment,
    findComment,
    deleteComment
  ],
  triggerGroups: [feedbackEvents],
  triggers: [newTask, newComment]
});
