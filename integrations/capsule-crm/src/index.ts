import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createEntry,
  createOpportunity,
  createParty,
  createProject,
  createTask,
  deleteOpportunity,
  deleteParty,
  deleteProject,
  deleteTask,
  getCurrentUser,
  getOpportunity,
  getParty,
  getProject,
  getTask,
  listEntries,
  listOpportunities,
  listParties,
  listPipelines,
  listProjects,
  listTasks,
  listTeams,
  listUsers,
  manageTags,
  searchOpportunities,
  searchParties,
  updateOpportunity,
  updateParty,
  updateProject,
  updateTask
} from './tools';
import { capsuleRecords, capsuleTriggers } from './triggers/records';

export let provider = Slate.create({
  spec,
  triggerGroups: [capsuleRecords],
  triggers: capsuleTriggers,
  tools: [
    listParties,
    getCurrentUser,
    getOpportunity,
    getParty,
    getProject,
    getTask,
    createParty,
    updateParty,
    deleteParty,
    searchParties,
    searchOpportunities,
    listOpportunities,
    createOpportunity,
    updateOpportunity,
    deleteOpportunity,
    listProjects,
    createProject,
    updateProject,
    deleteProject,
    listTasks,
    listTeams,
    createTask,
    updateTask,
    deleteTask,
    listEntries,
    createEntry,
    manageTags,
    listPipelines,
    listUsers
  ],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.capsulecrm.com/api/v2/users/current',
          expectStatus: [401]
        }
      ]
    })
  }
});
