import { createPublicHealthCheck, Slate } from '@slates/provider';
import { spec } from './spec';
import {
  createCustomer,
  createFulfillment,
  createProduct,
  deleteProduct,
  getCustomer,
  getOrder,
  getProduct,
  getShop,
  listCustomers,
  listLocations,
  listOrders,
  listProducts,
  manageCollections,
  manageDiscounts,
  manageDraftOrders,
  manageInventory,
  manageMetafields,
  manageOrder,
  managePages,
  manageVariants,
  updateCustomer,
  updateProduct
} from './tools';
import { orderCreated, orderEvents, productCreated, productEvents } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    listProducts,
    getProduct,
    createProduct,
    updateProduct,
    deleteProduct,
    manageVariants,
    listOrders,
    getOrder,
    manageOrder,
    listCustomers,
    getCustomer,
    createCustomer,
    updateCustomer,
    manageInventory,
    listLocations,
    createFulfillment,
    manageCollections,
    manageDiscounts,
    manageDraftOrders,
    getShop,
    managePages,
    manageMetafields
  ],
  triggerGroups: [productEvents, orderEvents],
  triggers: [productCreated, orderCreated],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'identity_service',
          url: 'https://accounts.shopify.com/.well-known/openid-configuration',
          expectStatus: [200],
          bodyIncludes: 'issuer'
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://www.shopifystatus.com/api/v2/status.json'
      }
    })
  }
});
