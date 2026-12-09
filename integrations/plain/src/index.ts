import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  assignThread,
  changeThreadPriority,
  createNote,
  createThread,
  createTimelineEvent,
  deleteCustomer,
  getCurrentUser,
  getCustomer,
  getTenant,
  getThread,
  listCompanies,
  listCustomerGroups,
  listCustomers,
  listLabelTypes,
  listTenants,
  listThreads,
  listThreadTimeline,
  listUsers,
  manageCustomerGroups,
  manageCustomerTenants,
  manageThreadLabels,
  replyToThread,
  sendEmail,
  updateCustomerCompany,
  updateThreadStatus,
  upsertCustomer,
  upsertTenant
} from './tools';
export let provider = Slate.create({
  spec,
  tools: [
    upsertCustomer,
    getCustomer,
    listCustomers,
    deleteCustomer,
    updateCustomerCompany,
    createThread,
    getThread,
    listThreads,
    updateThreadStatus,
    assignThread,
    changeThreadPriority,
    replyToThread,
    manageThreadLabels,
    listLabelTypes,
    sendEmail,
    createTimelineEvent,
    upsertTenant,
    manageCustomerTenants,
    manageCustomerGroups,
    listCustomerGroups,
    getCurrentUser,
    listUsers,
    listCompanies,
    listTenants,
    getTenant,
    createNote,
    listThreadTimeline
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://core-api.uk.plain.com/graphql/v1',
          expectStatus: [401],
          method: 'POST',
          body: '{"query":"{ viewer { id } }"}'
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.plain.com/api/v2/status.json'
      }
    })
  }
});
