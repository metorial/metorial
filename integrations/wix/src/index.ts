import { Slate } from 'slates';
import { spec } from './spec';
import {
  getCatalogVersion,
  getSiteProperties,
  listDataCollections,
  manageBlog,
  manageBookings,
  manageCollections,
  manageContacts,
  manageDataItems,
  manageEvents,
  manageMedia,
  manageMembers,
  manageOrderFulfillments,
  manageOrders,
  managePricingPlans,
  manageProducts
} from './tools';
import { commerceOrders, orderCreated } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    manageProducts,
    manageOrders,
    manageContacts,
    manageBlog,
    manageBookings,
    manageEvents,
    manageCollections,
    getCatalogVersion,
    getSiteProperties,
    manageDataItems,
    listDataCollections,
    managePricingPlans,
    manageMembers,
    manageMedia,
    manageOrderFulfillments
  ],
  triggerGroups: [commerceOrders],
  triggers: [orderCreated]
});
