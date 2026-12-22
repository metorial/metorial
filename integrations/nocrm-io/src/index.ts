import { Slate } from 'slates';
import { spec } from './spec';
import {
  createLead,
  deleteLead,
  duplicateLead,
  getLead,
  getLeadHistory,
  listLeadDuplicates,
  listLeads,
  listPipelinesSteps,
  listPostSalesProcesses,
  listUnassignedLeads,
  listUsers,
  manageClientFolders,
  manageLeadComments,
  manageProspecting,
  manageTeams,
  sendLeadEmail,
  updateLead,
  whoAmI
} from './tools';
import { noCrmLeadChanged, noCrmLeadEvents } from './triggers/leads';

export let provider = Slate.create({
  spec,
  triggerGroups: [noCrmLeadEvents],
  triggers: [noCrmLeadChanged],
  tools: [
    whoAmI,
    createLead,
    getLead,
    listLeads,
    listLeadDuplicates,
    listUnassignedLeads,
    updateLead,
    deleteLead,
    duplicateLead,
    manageLeadComments,
    getLeadHistory,
    sendLeadEmail,
    manageClientFolders,
    listUsers,
    manageTeams,
    manageProspecting,
    listPostSalesProcesses,
    listPipelinesSteps
  ]
});
