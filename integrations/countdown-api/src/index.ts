import { Slate } from 'slates';
import { spec } from './spec';
import {
  getAccount,
  getAutocomplete,
  getCollection,
  getCollectionResults,
  getProduct,
  getReviews,
  getSellerFeedback,
  getSellerProfile,
  listCollectionRequests,
  listCollections,
  listDestinations,
  listErrorLogs,
  manageCollection,
  manageCollectionRequests,
  searchProducts
} from './tools';
import { resultSetCompleted, resultSetEvents } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    searchProducts,
    getProduct,
    getReviews,
    getSellerProfile,
    getSellerFeedback,
    getAutocomplete,
    manageCollection,
    listCollections,
    getCollectionResults,
    getCollection,
    listCollectionRequests,
    manageCollectionRequests,
    listDestinations,
    listErrorLogs,
    getAccount
  ],
  triggerGroups: [resultSetEvents],
  triggers: [resultSetCompleted]
});
