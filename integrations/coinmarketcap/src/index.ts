import { Slate } from 'slates';
import { spec } from './spec';
import {
  convertPrice,
  getCryptocurrencyInfo,
  getCryptocurrencyQuotes,
  getExchangeInfo,
  getGlobalMetrics,
  getKeyInfo,
  getMarketPairs,
  listCryptocurrencies,
  listExchanges,
  listFiatCurrencies,
  searchCryptocurrencies,
  searchExchanges
} from './tools';
import { cryptocurrencyListed, cryptocurrencyListings } from './triggers/listings';

export let provider = Slate.create({
  spec,
  tools: [
    listCryptocurrencies,
    getCryptocurrencyQuotes,
    getCryptocurrencyInfo,
    convertPrice,
    getGlobalMetrics,
    searchCryptocurrencies,
    getMarketPairs,
    listExchanges,
    getExchangeInfo,
    listFiatCurrencies,
    getKeyInfo,
    searchExchanges
  ],
  triggerGroups: [cryptocurrencyListings],
  triggers: [cryptocurrencyListed]
});
