import { Slate } from 'slates';
import { spec } from './spec';
import {
  generateReport,
  getCompany,
  getCurrentUser,
  listAccounts,
  listClients,
  listEstimates,
  listExpenses,
  listInvoices,
  listProjects,
  listTasks,
  listTimeEntries,
  listUsers,
  manageClient,
  manageContact,
  manageEstimate,
  manageExpense,
  manageInvoice,
  manageProject,
  manageTask,
  manageTimeEntry,
  manageUser,
  recordInvoicePayment,
  sendInvoice,
  startStopTimer
} from './tools';
import { timeEntryChanged, timeEntryChanges } from './triggers/time-entries';

export let provider = Slate.create({
  spec,
  tools: [
    manageTimeEntry,
    listTimeEntries,
    startStopTimer,
    manageProject,
    listProjects,
    manageClient,
    listClients,
    manageInvoice,
    listInvoices,
    sendInvoice,
    recordInvoicePayment,
    manageExpense,
    listExpenses,
    manageTask,
    listTasks,
    manageUser,
    listUsers,
    manageEstimate,
    manageContact,
    generateReport,
    getCompany,
    getCurrentUser,
    listAccounts,
    listEstimates
  ],
  triggerGroups: [timeEntryChanges],
  triggers: [timeEntryChanged]
});
