import { createPublicHealthCheck, Slate } from '@slates/provider';
import { spec } from './spec';
import {
  createAccount,
  createBill,
  createCustomer,
  createEstimate,
  createInvoice,
  createItem,
  createJournalEntry,
  createPayment,
  createSalesReceipt,
  createVendor,
  deleteSalesReceipt,
  getAccount,
  getCompanyInfo,
  getCustomer,
  getInvoice,
  getPayment,
  getReport,
  getSalesReceipt,
  getVendor,
  payBill,
  queryEntities,
  recordExpense,
  searchCustomersAndVendors,
  updateCustomer,
  updateItem
} from './tools';
import { accountingEvents, triggers } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    createInvoice,
    getInvoice,
    createCustomer,
    updateCustomer,
    getCustomer,
    createVendor,
    getVendor,
    createPayment,
    getPayment,
    createBill,
    payBill,
    createItem,
    updateItem,
    createAccount,
    getAccount,
    createEstimate,
    createSalesReceipt,
    getSalesReceipt,
    deleteSalesReceipt,
    createJournalEntry,
    recordExpense,
    getReport,
    queryEntities,
    searchCustomersAndVendors,
    getCompanyInfo
  ],
  triggerGroups: [accountingEvents],
  triggers,
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://quickbooks.api.intuit.com/v3/company/0/companyinfo/0',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.developer.intuit.com/api/v2/status.json'
      }
    })
  }
});
