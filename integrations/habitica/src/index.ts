import { Slate } from 'slates';
import { spec } from './spec';
import {
  castSkill,
  createTask,
  deleteTask,
  getContent,
  getTask,
  getUserProfile,
  listTasks,
  manageChallenge,
  manageChecklist,
  manageGroup,
  manageInventory,
  manageQuest,
  manageTags,
  scoreTask,
  sendMessage,
  updateTask
} from './tools';
import { taskActivity, taskActivityTriggers } from './triggers/task-activity';

export let provider = Slate.create({
  spec,
  tools: [
    createTask,
    listTasks,
    updateTask,
    deleteTask,
    scoreTask,
    getUserProfile,
    getTask,
    manageChecklist,
    castSkill,
    manageGroup,
    sendMessage,
    manageChallenge,
    manageTags,
    manageQuest,
    manageInventory,
    getContent
  ],
  triggerGroups: [taskActivity],
  triggers: taskActivityTriggers
});
