import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createAddress,
  createBatch,
  createCustomsDeclaration,
  createManifest,
  createOrder,
  createParcelTemplate,
  createRefund,
  createShipment,
  downloadShippingDocument,
  getCurrentContext,
  getRates,
  getShipment,
  getShippingResource,
  getTransaction,
  listAddresses,
  listCarrierAccounts,
  listOrders,
  listParcelTemplates,
  listTransactions,
  purchaseBatch,
  purchaseLabel,
  registerTracking,
  schedulePickup,
  trackShipment,
  validateAddress
} from './tools';
import {
  shippingEvents,
  trackingUpdated,
  transactionCreated,
  transactionUpdated
} from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    getCurrentContext,
    getShippingResource,
    downloadShippingDocument,
    createAddress,
    validateAddress,
    listAddresses,
    createShipment,
    getShipment,
    getRates,
    purchaseLabel,
    getTransaction,
    listTransactions,
    trackShipment,
    registerTracking,
    createCustomsDeclaration,
    createOrder,
    listOrders,
    listCarrierAccounts,
    createManifest,
    schedulePickup,
    createRefund,
    createParcelTemplate,
    listParcelTemplates,
    createBatch,
    purchaseBatch
  ],
  triggerGroups: [shippingEvents],
  triggers: [trackingUpdated, transactionCreated, transactionUpdated],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.goshippo.com/addresses/',
          expectStatus: [401]
        }
      ]
    })
  }
});
