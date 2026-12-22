import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createOrder,
  fulfillOrder,
  getContact,
  getContactTransactionSummaries,
  getOrder,
  getProduct,
  getProfile,
  getSiteInfo,
  listContacts,
  listOrders,
  listProducts,
  listProfiles,
  listStorePages,
  listTransactions,
  manageContact,
  manageContactAddress,
  manageInventory,
  manageProduct,
  manageProductVariant
} from './tools';
import { commerceOrders, orderCreated, orderUpdated } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    listOrders,
    getOrder,
    createOrder,
    fulfillOrder,
    listProducts,
    getProduct,
    manageProduct,
    manageProductVariant,
    manageInventory,
    listContacts,
    getContact,
    manageContact,
    manageContactAddress,
    getContactTransactionSummaries,
    listProfiles,
    getProfile,
    listTransactions,
    getSiteInfo,
    listStorePages
  ],
  triggerGroups: [commerceOrders],
  triggers: [orderCreated, orderUpdated],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.squarespace.com/1.0/commerce/products',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.squarespace.com/api/v2/status.json'
      }
    })
  }
});
