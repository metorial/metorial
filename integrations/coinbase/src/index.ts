import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  buySellCrypto,
  depositWithdraw,
  getCandles,
  getExchangeRates,
  getMarketData,
  getPrices,
  getTransactionSummary,
  getUserProfile,
  listFills,
  listPaymentMethods,
  listProducts,
  listTransactions,
  manageAccounts,
  manageAddresses,
  manageCommerceCharges,
  manageOrders,
  managePortfolios,
  sendCrypto
} from './tools';
import { transactionCreated, transactionEvents } from './triggers/transaction-events';

export let provider = Slate.create({
  spec,
  tools: [
    manageAccounts,
    sendCrypto,
    listTransactions,
    buySellCrypto,
    depositWithdraw,
    manageOrders,
    managePortfolios,
    listProducts,
    getCandles,
    getMarketData,
    listFills,
    getTransactionSummary,
    listPaymentMethods,
    getPrices,
    getExchangeRates,
    getUserProfile,
    manageAddresses,
    manageCommerceCharges
  ],
  triggerGroups: [transactionEvents],
  triggers: [transactionCreated],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'public_endpoint',
          url: 'https://api.coinbase.com/v2/time',
          expectStatus: [200],
          bodyIncludes: '"epoch"'
        },
        {
          name: 'unauthenticated_request',
          url: 'https://api.coinbase.com/v2/user',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.coinbase.com/api/v2/status.json'
      }
    })
  }
});
