import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createDocument,
  createEpic,
  createIteration,
  createObjective,
  createStory,
  deleteEpic,
  deleteStory,
  getCurrentMember,
  getDocument,
  getEpic,
  getStory,
  listCustomFields,
  listDocuments,
  listEpics,
  listIterations,
  listLabels,
  listMembers,
  listObjectives,
  listStoryComments,
  listTeams,
  listWorkflows,
  manageLabels,
  manageStoryComments,
  manageStoryTasks,
  searchStories,
  updateDocument,
  updateEpic,
  updateIteration,
  updateObjective,
  updateStory
} from './tools';
import { storyCreated, storyEvents, storyUpdated } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    createStory,
    getStory,
    updateStory,
    deleteStory,
    searchStories,
    manageStoryComments,
    manageStoryTasks,
    createEpic,
    getEpic,
    updateEpic,
    deleteEpic,
    listEpics,
    createIteration,
    updateIteration,
    listIterations,
    createObjective,
    updateObjective,
    listObjectives,
    listStoryComments,
    listWorkflows,
    listMembers,
    listTeams,
    listLabels,
    listCustomFields,
    listDocuments,
    manageLabels,
    createDocument,
    getCurrentMember,
    getDocument,
    updateDocument
  ],
  triggerGroups: [storyEvents],
  triggers: [storyCreated, storyUpdated],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.app.shortcut.com/api/v3/member',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.shortcut.com/api/v2/status.json'
      }
    })
  }
});
