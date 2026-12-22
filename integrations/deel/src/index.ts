import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  calculateEorCost,
  createContract,
  downloadInvoice,
  getContract,
  getCurrentOrganization,
  getCurrentUser,
  getEorCountryGuide,
  getFileUrl,
  getPerson,
  listContracts,
  listInvoices,
  listOrganizationData,
  listPayments,
  listPeople,
  manageContract,
  manageInvoiceAdjustments,
  manageTimeOff,
  manageTimesheets
} from './tools';
import { contractCreated, contractEvents, contractStatusUpdated } from './triggers/contracts';
export let provider = Slate.create({
  spec,
  tools: [
    getCurrentUser,
    getCurrentOrganization,
    downloadInvoice,
    getFileUrl,
    listContracts,
    getContract,
    createContract,
    manageContract,
    listPeople,
    getPerson,
    manageTimesheets,
    manageTimeOff,
    manageInvoiceAdjustments,
    listInvoices,
    listPayments,
    listOrganizationData,
    getEorCountryGuide,
    calculateEorCost
  ],
  triggerGroups: [contractEvents],
  triggers: [contractCreated, contractStatusUpdated],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.letsdeel.com/rest/v2/contracts',
          expectStatus: [401]
        }
      ]
    })
  }
});
