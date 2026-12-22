import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';

import {
  createBill,
  createContact,
  createEstimate,
  createExpense,
  createInvoice,
  createProject,
  createTask,
  createTimeslip,
  deleteContact,
  deleteExpense,
  deleteInvoice,
  deleteProject,
  deleteTimeslip,
  downloadInvoicePdf,
  emailInvoice,
  getBalanceSheet,
  getCompany,
  getContact,
  getCurrentUser,
  getInvoice,
  getProfitAndLoss,
  getTrialBalance,
  listBankAccounts,
  listBankTransactions,
  listBills,
  listCategories,
  listContacts,
  listCreditNotes,
  listEstimates,
  listExpenses,
  listInvoices,
  listProjects,
  listTasks,
  listTimeslips,
  listUsers,
  updateContact,
  updateExpense,
  updateInvoice,
  updateProject,
  updateTimeslip
} from './tools';
import { contactChanged, invoiceChanged, recordChanges } from './triggers';

export let provider = Slate.create({
  spec,
  tools: [
    listContacts,
    getContact,
    createContact,
    updateContact,
    deleteContact,
    listInvoices,
    getInvoice,
    createInvoice,
    updateInvoice,
    deleteInvoice,
    emailInvoice,
    listExpenses,
    createExpense,
    updateExpense,
    deleteExpense,
    listProjects,
    createProject,
    updateProject,
    deleteProject,
    listTimeslips,
    createTimeslip,
    updateTimeslip,
    deleteTimeslip,
    listBankAccounts,
    listBankTransactions,
    listBills,
    createBill,
    listEstimates,
    createEstimate,
    listTasks,
    createTask,
    listCreditNotes,
    getProfitAndLoss,
    getBalanceSheet,
    getTrialBalance,
    getCompany,
    getCurrentUser,
    downloadInvoicePdf,
    listUsers,
    listCategories
  ],
  triggerGroups: [recordChanges],
  triggers: [contactChanged, invoiceChanged],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.freeagent.com/v2/company',
          expectStatus: [400]
        }
      ]
    })
  }
});
