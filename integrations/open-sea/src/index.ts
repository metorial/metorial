import { Slate } from 'slates';
import { spec } from './spec';
import {
  getAccount,
  getCollection,
  getEvents,
  getListings,
  getNft,
  getOffers,
  listCollections,
  listNfts,
  refreshNftMetadata
} from './tools';
import {
  collectionEvents,
  collectionTriggers
} from './triggers/collection-events-trigger-group';

export let provider = Slate.create({
  spec,
  tools: [
    getNft,
    listNfts,
    getCollection,
    listCollections,
    getEvents,
    getListings,
    getOffers,
    getAccount,
    refreshNftMetadata
  ],
  triggerGroups: [collectionEvents],
  triggers: collectionTriggers
});
