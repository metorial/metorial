import { Slate } from 'slates';
import { spec } from './spec';
import {
  createCharge,
  createDatapoint,
  createGoal,
  deleteDatapoint,
  getGoal,
  getUser,
  listDatapoints,
  listGoals,
  manageGoal,
  updateDatapoint,
  updateGoal
} from './tools';
import { datapointSaved, goalActivity, goalDue } from './triggers/events';
export let provider = Slate.create({
  spec,
  tools: [
    getUser,
    listGoals,
    getGoal,
    createGoal,
    updateGoal,
    manageGoal,
    createDatapoint,
    listDatapoints,
    updateDatapoint,
    deleteDatapoint,
    createCharge
  ],
  triggerGroups: [goalActivity],
  triggers: [datapointSaved, goalDue]
});
