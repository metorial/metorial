import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  deleteLead,
  deleteTask,
  getCurrentUser,
  getLeadTool,
  getTasks,
  listActivities,
  listContacts,
  listLeadsTool,
  listOpportunities,
  listPipelinesAndStatuses,
  listSmartViews,
  listUsers,
  manageContact,
  manageEmailTemplate,
  manageLeadTool,
  manageNote,
  manageOpportunity,
  manageTask,
  searchLeads,
  sendEmail
} from './tools';
import { crmEvents, crmTriggers } from './triggers';

export let provider = Slate.create({
  spec,
  triggerGroups: [crmEvents],
  triggers: crmTriggers,
  tools: [
    manageLeadTool,
    getLeadTool,
    listLeadsTool,
    deleteLead,
    manageContact,
    listContacts,
    manageOpportunity,
    listOpportunities,
    manageTask,
    listActivities,
    manageNote,
    sendEmail,
    manageEmailTemplate,
    searchLeads,
    listSmartViews,
    listPipelinesAndStatuses,
    listUsers,
    getCurrentUser,
    getTasks,
    deleteTask
  ],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.close.com/api/v1/me/',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.close.com/api/v2/status.json'
      }
    })
  }
});
