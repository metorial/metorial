import { Slate } from 'slates';
import { spec } from './spec';
import {
  fulfillOrder,
  getStoreInfo,
  manageCart,
  manageCategory,
  manageCms,
  manageCustomer,
  manageInventory,
  manageOrder,
  manageProduct,
  manageProductMedia,
  searchCustomers,
  searchOrders,
  searchProducts
} from './tools';
import { orderCreated, orderEvents } from './triggers/order-events';
export let provider = Slate.create({
  spec,
  tools: [
    manageProduct,
    searchProducts,
    manageOrder,
    searchOrders,
    fulfillOrder,
    manageCustomer,
    searchCustomers,
    manageInventory,
    manageProductMedia,
    manageCart,
    manageCategory,
    manageCms,
    getStoreInfo
  ],
  triggerGroups: [orderEvents],
  triggers: [orderCreated]
});
