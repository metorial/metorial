import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  deleteContact,
  enrollActionPlan,
  listDeals,
  listPipelines,
  listTasks,
  listUsers,
  logCall,
  manageAppointment,
  manageContact,
  manageDeal,
  manageNote,
  manageTask,
  searchContacts,
  sendEvent,
  sendTextMessage,
  whoAmI
} from './tools';
export let provider = Slate.create({
  spec,
  tools: [
    manageContact,
    searchContacts,
    deleteContact,
    sendEvent,
    manageTask,
    manageNote,
    logCall,
    sendTextMessage,
    manageDeal,
    manageAppointment,
    listUsers,
    listDeals,
    listTasks,
    enrollActionPlan,
    listPipelines,
    whoAmI
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.followupboss.com/v1/me',
          expectStatus: [401]
        }
      ]
    })
  }
});
