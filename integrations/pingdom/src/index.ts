import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createCheck,
  createContact,
  createMaintenance,
  createTeam,
  createTmsCheck,
  deleteCheck,
  deleteContact,
  deleteMaintenance,
  deleteTeam,
  deleteTmsCheck,
  getAccountInfo,
  getActions,
  getAnalysis,
  getCheck,
  getCheckResults,
  getMaintenance,
  getProbes,
  getSummary,
  getTmsCheck,
  listChecks,
  listContacts,
  listMaintenance,
  listTeams,
  listTmsChecks,
  performSingleCheck,
  updateCheck,
  updateContact,
  updateMaintenance,
  updateTeam,
  updateTmsCheck
} from './tools';
import { uptimeDown, uptimeEvents, uptimeUp } from './triggers/uptime';

export let provider = Slate.create({
  spec,
  tools: [
    listChecks,
    getCheck,
    createCheck,
    createTmsCheck,
    updateTmsCheck,
    getMaintenance,
    updateCheck,
    deleteCheck,
    getCheckResults,
    getSummary,
    listContacts,
    createContact,
    updateContact,
    deleteContact,
    listTeams,
    createTeam,
    updateTeam,
    deleteTeam,
    listMaintenance,
    createMaintenance,
    updateMaintenance,
    deleteMaintenance,
    listTmsChecks,
    getTmsCheck,
    deleteTmsCheck,
    performSingleCheck,
    getProbes,
    getAccountInfo,
    getActions,
    getAnalysis
  ],
  triggerGroups: [uptimeEvents],
  triggers: [uptimeDown, uptimeUp],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.pingdom.com/api/3.1/checks',
          expectStatus: [401]
        }
      ]
    })
  }
});
