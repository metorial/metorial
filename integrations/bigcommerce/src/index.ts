import { Slate } from 'slates';
import { spec } from './spec';
import {
  createProduct,
  deleteProduct,
  getOrder,
  getProduct,
  getStoreInformation,
  listChannels,
  listCustomers,
  listOrderStatuses,
  listOrders,
  listProducts,
  manageBrand,
  manageCart,
  manageCategory,
  manageCoupon,
  manageCustomer,
  manageInventory,
  manageOrderShipment,
  managePage,
  managePriceList,
  manageSubscriber,
  updateOrder,
  updateProduct
} from './tools';
import { orderCreated, orderEvents } from './triggers/order-events';
export let provider = Slate.create({
  spec,
  tools: [
    listProducts,
    getProduct,
    createProduct,
    updateProduct,
    deleteProduct,
    listOrders,
    getOrder,
    updateOrder,
    manageOrderShipment,
    listCustomers,
    manageCustomer,
    manageCart,
    manageInventory,
    manageCategory,
    manageBrand,
    manageCoupon,
    managePage,
    getStoreInformation,
    manageSubscriber,
    listChannels,
    managePriceList,
    listOrderStatuses
  ],
  triggerGroups: [orderEvents],
  triggers: [orderCreated]
});
