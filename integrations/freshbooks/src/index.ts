import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  getClient,
  getIdentity,
  getInvoice,
  getResource,
  listClients,
  listExpenses,
  listInvoices,
  listItems,
  listPayments,
  listProjects,
  listResources,
  listTaxes,
  listTimeEntries,
  manageClients,
  manageCreditNotes,
  manageEstimates,
  manageExpenses,
  manageInvoices,
  manageItems,
  managePayments,
  manageProjects,
  manageTaxes,
  manageTimeEntries
} from './tools';
import { invoiceChanged, invoiceChanges } from './triggers/invoices';
export let provider = Slate.create({
  spec,
  tools: [
    getIdentity,
    getResource,
    listResources,
    manageClients,
    listClients,
    getClient,
    manageInvoices,
    listInvoices,
    getInvoice,
    managePayments,
    listPayments,
    manageEstimates,
    manageExpenses,
    listExpenses,
    manageTimeEntries,
    listTimeEntries,
    manageProjects,
    listProjects,
    manageTaxes,
    listTaxes,
    manageItems,
    listItems,
    manageCreditNotes
  ],
  triggerGroups: [invoiceChanges],
  triggers: [invoiceChanged],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.freshbooks.com/auth/api/v1/users/me',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.freshbooks.com/api/v2/status.json'
      }
    })
  }
});
