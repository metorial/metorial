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
  triggers: [],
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
