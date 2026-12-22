import { createPublicHealthCheck, Slate } from '@slates/provider';
import { spec } from './spec';
import {
  addTracking,
  authorizeOrder,
  captureOrder,
  createInvoice,
  createOrder,
  createSubscription,
  getOrder,
  getPayout,
  listInvoices,
  manageBillingPlan,
  manageDispute,
  manageInvoice,
  managePayment,
  manageProduct,
  manageSubscription,
  searchInvoices,
  searchTransactions,
  sendPayout
} from './tools';
import { captureCompleted, captureEvents } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    createOrder,
    getOrder,
    authorizeOrder,
    captureOrder,
    managePayment,
    createInvoice,
    manageInvoice,
    listInvoices,
    searchInvoices,
    manageProduct,
    manageBillingPlan,
    createSubscription,
    manageSubscription,
    sendPayout,
    getPayout,
    manageDispute,
    searchTransactions,
    addTracking
  ],
  triggerGroups: [captureEvents],
  triggers: [captureCompleted],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api-m.paypal.com/v1/identity/oauth2/userinfo',
          expectStatus: [401]
        }
      ]
    })
  }
});
