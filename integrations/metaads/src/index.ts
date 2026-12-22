import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  addUsersToAudience,
  createAd,
  createAdCreative,
  createAdSet,
  createCampaign,
  createCustomAudience,
  deleteAd,
  deleteAdSet,
  deleteCampaign,
  deleteCustomAudience,
  getAd,
  getAdCreative,
  getAdSet,
  getCampaign,
  getCustomAudience,
  getInsights,
  getLeads,
  listAdAccounts,
  listAdCreatives,
  listAdSets,
  listAds,
  listBusinesses,
  listCampaigns,
  listCatalogProducts,
  listCustomAudiences,
  listLeadForms,
  listPages,
  listProductCatalogs,
  removeUsersFromAudience,
  searchAdLibrary,
  sendConversionEvents,
  updateAd,
  updateAdSet,
  updateCampaign
} from './tools';
import { adAccountActivity, adCreated, adSetCreated, campaignCreated } from './triggers';
import { leadCreated, leadFormSubmissions } from './triggers/leads';

export let provider = Slate.create({
  spec,
  tools: [
    listCampaigns,
    getCampaign,
    listBusinesses,
    listAdAccounts,
    listPages,
    createCampaign,
    updateCampaign,
    deleteCampaign,
    listAdSets,
    getAdSet,
    createAdSet,
    updateAdSet,
    deleteAdSet,
    listAds,
    getAd,
    createAd,
    updateAd,
    deleteAd,
    listAdCreatives,
    getAdCreative,
    createAdCreative,
    getInsights,
    listCustomAudiences,
    getCustomAudience,
    createCustomAudience,
    addUsersToAudience,
    removeUsersFromAudience,
    deleteCustomAudience,
    listProductCatalogs,
    listCatalogProducts,
    sendConversionEvents,
    searchAdLibrary,
    listLeadForms,
    getLeads
  ],
  triggerGroups: [adAccountActivity, leadFormSubmissions],
  triggers: [campaignCreated, adSetCreated, adCreated, leadCreated],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://graph.facebook.com/v21.0/me',
          expectStatus: [400],
          bodyIncludes: 'access token'
        }
      ]
    })
  }
});
