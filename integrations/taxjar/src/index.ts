import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  calculateTax,
  createCustomer,
  createOrder,
  createRefund,
  deleteCustomer,
  deleteOrder,
  deleteRefund,
  getCustomer,
  getOrder,
  getRefund,
  listCategories,
  listCustomers,
  listNexusRegions,
  listOrders,
  listRefunds,
  listSummarizedRates,
  lookupRates,
  updateCustomer,
  updateOrder,
  updateRefund,
  validateAddress
} from './tools';
export let provider = Slate.create({
  spec,
  tools: [
    calculateTax,
    lookupRates,
    listCategories,
    listOrders,
    getOrder,
    createOrder,
    updateOrder,
    deleteOrder,
    listRefunds,
    getRefund,
    createRefund,
    updateRefund,
    deleteRefund,
    listCustomers,
    getCustomer,
    createCustomer,
    updateCustomer,
    deleteCustomer,
    listNexusRegions,
    validateAddress,
    listSummarizedRates
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.taxjar.com/v2/categories',
          expectStatus: [401]
        }
      ]
    })
  }
});
