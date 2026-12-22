import { Slate } from 'slates';
import { spec } from './spec';
import {
  createOrder,
  createOrdersFromCsv,
  getCompanyDetails,
  getCurrentUser,
  getDevicePrices,
  getOrderDetails,
  listOrders
} from './tools';
import { orders, orderTriggers } from './triggers/orders';

export let provider = Slate.create({
  spec,
  tools: [
    createOrder,
    listOrders,
    getOrderDetails,
    getCompanyDetails,
    getDevicePrices,
    getCurrentUser,
    createOrdersFromCsv
  ],
  triggerGroups: [orders],
  triggers: orderTriggers
});
