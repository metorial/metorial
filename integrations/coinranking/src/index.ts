import { Slate } from 'slates';
import { spec } from './spec';
import {
  getCoinDetails,
  getCoinPrice,
  getCoinPriceHistory,
  getGlobalStats,
  getTrendingCoins,
  listCoins,
  listReferenceCurrencies,
  listTags,
  searchCoins
} from './tools';
import { coinListed, coinListings } from './triggers/listings';

export let provider = Slate.create({
  spec,
  tools: [
    searchCoins,
    listCoins,
    getCoinDetails,
    getCoinPrice,
    getCoinPriceHistory,
    getTrendingCoins,
    getGlobalStats,
    listReferenceCurrencies,
    listTags
  ],
  triggerGroups: [coinListings],
  triggers: [coinListed]
});
