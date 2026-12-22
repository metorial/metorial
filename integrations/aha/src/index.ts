import { Slate } from 'slates';
import { spec } from './spec';
import {
  getFeature,
  listEpics,
  listFeatures,
  listGoalsAndInitiatives,
  listIdeas,
  listProducts,
  listReleases,
  listUsers,
  manageComment,
  manageEpic,
  manageFeature,
  manageGoal,
  manageIdea,
  manageInitiative,
  manageRelease,
  manageTodo,
  whoAmI
} from './tools';
import {
  recordAudits,
  recordCreated,
  recordDeleted,
  recordUpdated
} from './triggers/record-audits';

export let provider = Slate.create({
  spec,
  tools: [
    whoAmI,
    listProducts,
    listFeatures,
    getFeature,
    manageFeature,
    listReleases,
    manageRelease,
    listEpics,
    manageEpic,
    listIdeas,
    manageIdea,
    manageGoal,
    manageInitiative,
    listGoalsAndInitiatives,
    manageComment,
    manageTodo,
    listUsers
  ],
  triggerGroups: [recordAudits],
  triggers: [recordCreated, recordUpdated, recordDeleted]
});
