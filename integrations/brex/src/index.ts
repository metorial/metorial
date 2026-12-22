import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createTransfer,
  downloadExpenseReceipt,
  getCurrentUser,
  getFileUrl,
  getResource,
  listAccounts,
  listBudgets,
  listCards,
  listDepartmentsLocations,
  listExpenses,
  listTransactions,
  listTransfers,
  listUsers,
  listVendors,
  manageBudget,
  manageCard,
  manageUser,
  manageVendor,
  updateExpense
} from './tools';
import { cardTransactionSettled, cardTransactions } from './triggers/card-transactions';
export let provider = Slate.create({
  spec,
  tools: [
    getCurrentUser,
    getResource,
    downloadExpenseReceipt,
    getFileUrl,
    listUsers,
    manageUser,
    listCards,
    manageCard,
    listExpenses,
    updateExpense,
    listVendors,
    manageVendor,
    createTransfer,
    listTransfers,
    listBudgets,
    manageBudget,
    listTransactions,
    listAccounts,
    listDepartmentsLocations
  ],
  triggerGroups: [cardTransactions],
  triggers: [cardTransactionSettled],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://platform.brexapis.com/v2/users/me',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.brex.com/api/v2/status.json'
      }
    })
  }
});
