import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createInvoice,
  estimateActions,
  getInvoice,
  invoiceActions,
  listContacts,
  listCreditNotes,
  listEstimates,
  listExpenses,
  listInvoices,
  listItems,
  listPayments,
  listProjects,
  manageContact,
  manageCreditNote,
  manageEstimate,
  manageExpense,
  manageItem,
  managePayment,
  manageProject,
  manageRecurringInvoice,
  manageTimeEntry,
  updateInvoice
} from './tools';
export let provider = Slate.create({
  spec,
  tools: [
    createInvoice,
    getInvoice,
    updateInvoice,
    listInvoices,
    invoiceActions,
    estimateActions,
    manageContact,
    listContacts,
    manageEstimate,
    listEstimates,
    manageExpense,
    listExpenses,
    managePayment,
    listPayments,
    manageCreditNote,
    listCreditNotes,
    manageProject,
    listProjects,
    manageItem,
    listItems,
    manageTimeEntry,
    manageRecurringInvoice
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'identity_service',
          url: 'https://accounts.zoho.com/.well-known/openid-configuration',
          expectStatus: [200]
        }
      ]
    })
  }
});
