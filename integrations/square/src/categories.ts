import { toolCategory } from 'slates';
import {
  adjustInventory,
  cancelSubscription,
  createCard,
  createCustomer,
  createInvoice,
  createOrder,
  createPayment,
  createPaymentLink,
  createSubscription,
  deleteCatalogObject,
  deleteCustomer,
  deletePaymentLink,
  disableCard,
  getCard,
  getCatalogObject,
  getCustomer,
  getDispute,
  getInventory,
  getInvoice,
  getOrder,
  getPayment,
  getPaymentLink,
  getPayout,
  getRefund,
  getSubscription,
  listCards,
  listCustomers,
  listDisputes,
  listInvoices,
  listPaymentLinks,
  listPayments,
  listPayoutEntries,
  listPayouts,
  listRefunds,
  manageInvoice,
  managePayment,
  payOrder,
  refundPayment,
  searchCatalog,
  searchCustomers,
  searchInvoices,
  searchOrders,
  searchSubscriptions,
  updateCustomer,
  updateInvoice,
  updateOrder,
  updatePaymentLink,
  updateSubscription,
  upsertCatalogObject
} from './tools';

export let toolCategories = [
  toolCategory({
    key: 'payments',
    name: 'Payments',
    description: 'Payments, refunds, cards on file, disputes, and payouts.',
    tools: [
      listPayments,
      getPayment,
      createPayment,
      managePayment,
      refundPayment,
      listRefunds,
      getRefund,
      createCard,
      listCards,
      getCard,
      disableCard,
      listDisputes,
      getDispute,
      listPayouts,
      getPayout,
      listPayoutEntries
    ]
  }),
  toolCategory({
    key: 'orders',
    name: 'Orders & Checkout',
    description: 'Orders, order payment, and online checkout payment links.',
    tools: [
      searchOrders,
      getOrder,
      createOrder,
      updateOrder,
      payOrder,
      createPaymentLink,
      listPaymentLinks,
      getPaymentLink,
      updatePaymentLink,
      deletePaymentLink
    ]
  }),
  toolCategory({
    key: 'catalog',
    name: 'Catalog & Inventory',
    description:
      'Catalog items, variations, categories, and other catalog objects, plus inventory counts and adjustments.',
    tools: [
      searchCatalog,
      getCatalogObject,
      upsertCatalogObject,
      deleteCatalogObject,
      getInventory,
      adjustInventory
    ]
  }),
  toolCategory({
    key: 'customers',
    name: 'Customers',
    description: 'Customer profiles in the seller customer directory.',
    tools: [
      listCustomers,
      getCustomer,
      createCustomer,
      updateCustomer,
      deleteCustomer,
      searchCustomers
    ]
  }),
  toolCategory({
    key: 'invoices',
    name: 'Invoices',
    description: 'Invoices, including drafting, publishing, and cancelling them.',
    tools: [
      listInvoices,
      getInvoice,
      createInvoice,
      updateInvoice,
      searchInvoices,
      manageInvoice
    ]
  }),
  toolCategory({
    key: 'subscriptions',
    name: 'Subscriptions',
    description: 'Customer subscriptions to subscription plans.',
    tools: [
      createSubscription,
      searchSubscriptions,
      getSubscription,
      updateSubscription,
      cancelSubscription
    ]
  })
];
