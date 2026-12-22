import { Slate } from 'slates';
import { spec } from './spec';
import {
  getBulkEod,
  getCurrentUser,
  getDividendsSplits,
  getEconomicEvents,
  getExchangeDetails,
  getExchangeInfo,
  getFinancialCalendar,
  getFinancialNews,
  getFundamentals,
  getHistoricalPrices,
  getInsiderTransactions,
  getIntradayPrices,
  getLivePrices,
  getMacroIndicators,
  getOptionsChain,
  getSentiment,
  getTechnicalIndicators,
  screenStocks,
  searchInstruments
} from './tools';
import { financialNews, financialNewsArticle } from './triggers/financial-news';
export let provider = Slate.create({
  spec,
  tools: [
    getHistoricalPrices,
    getIntradayPrices,
    getLivePrices,
    getFundamentals,
    searchInstruments,
    getFinancialNews,
    getSentiment,
    screenStocks,
    getTechnicalIndicators,
    getFinancialCalendar,
    getInsiderTransactions,
    getOptionsChain,
    getMacroIndicators,
    getDividendsSplits,
    getExchangeInfo,
    getBulkEod,
    getCurrentUser,
    getEconomicEvents,
    getExchangeDetails
  ],
  triggerGroups: [financialNews],
  triggers: [financialNewsArticle]
});
