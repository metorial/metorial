import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  deleteResource,
  getItem,
  getSalesOrder,
  listContacts,
  listInvoices,
  listItems,
  listPurchaseOrders,
  listSalesOrders,
  listWarehouses,
  manageBill,
  manageContact,
  manageCreditNote,
  manageInvoice,
  manageItem,
  managePackageShipment,
  managePurchaseOrder,
  manageSalesOrder,
  manageTransferOrder,
  recordCustomerPayment,
  recordInventoryAdjustment
} from './tools';
export let provider = Slate.create({
  spec,
  tools: [
    manageItem,
    getItem,
    listItems,
    manageContact,
    listContacts,
    manageSalesOrder,
    getSalesOrder,
    listSalesOrders,
    manageInvoice,
    listInvoices,
    managePurchaseOrder,
    listPurchaseOrders,
    manageBill,
    managePackageShipment,
    manageCreditNote,
    recordCustomerPayment,
    recordInventoryAdjustment,
    manageTransferOrder,
    listWarehouses,
    deleteResource
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'identity_service',
          url: 'https://accounts.zoho.com/.well-known/openid-configuration',
          expectStatus: [200]
        }
      ]
    })
  }
});
