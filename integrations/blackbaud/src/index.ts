import { Slate } from 'slates';
import { spec } from './spec';
import {
  createAction,
  createConstituent,
  createGift,
  getAction,
  getAppeal,
  getCampaign,
  getConstituent,
  getFund,
  getGift,
  getGivingSummary,
  getListResults,
  getOpportunity,
  listActions,
  listAppeals,
  listCampaigns,
  listConstituents,
  listFunds,
  listGifts,
  listLists,
  listOpportunities,
  searchConstituents,
  updateAction,
  updateConstituent
} from './tools';
import {
  constituentCreated,
  constituentEvents,
  constituentUpdated
} from './triggers/constituent-events';
export let provider = Slate.create({
  spec,
  tools: [
    searchConstituents,
    listConstituents,
    getConstituent,
    createConstituent,
    updateConstituent,
    getGivingSummary,
    listGifts,
    getGift,
    createGift,
    listActions,
    createAction,
    updateAction,
    getAction,
    listOpportunities,
    getOpportunity,
    listCampaigns,
    getCampaign,
    listFunds,
    getFund,
    listAppeals,
    getAppeal,
    listLists,
    getListResults
  ],
  triggerGroups: [constituentEvents],
  triggers: [constituentCreated, constituentUpdated]
});
